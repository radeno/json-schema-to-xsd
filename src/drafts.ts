import type { JsonSchema, JsonSchemaOrBoolean } from './schema.ts'

/** A JSON Schema version. */
export type Draft = 'draft-04' | 'draft-06' | 'draft-07' | '2019-09' | '2020-12' | 'v1/2026'

/** A part of the schema the XSD does not express, or that its draft ignores. */
export interface UnsupportedKeyword {
  /** property path of the element it belongs to (empty for the root) */
  readonly path: readonly string[]
  readonly keyword: string
  readonly message: string
}

const ORDER: readonly Draft[] = ['draft-04', 'draft-06', 'draft-07', '2019-09', '2020-12', 'v1/2026']

/**
 * The draft a `$schema` URI names; undefined for none or another meta-schema (OpenAPI, a custom one). The stable
 * release v1/2026 is named `https://json-schema.org/v1/2026`, the latest v1 release `https://json-schema.org/v1`.
 */
export const draftOf = (uri: unknown): Draft | undefined => {
  if (typeof uri !== 'string') return undefined
  if (/^https:\/\/json-schema\.org\/v1(\/2026)?\/?$/.test(uri)) return 'v1/2026'
  const match = /^https?:\/\/json-schema\.org\/(?:(draft-0[3467])\/schema|draft\/(2019-09|2020-12)\/schema)#?$/.exec(
    uri,
  )
  const draft = match?.[1] ?? match?.[2]
  if (draft === 'draft-03') throw new Error('JSON Schema draft 3 is not supported (its required and type differ)')
  return draft as Draft | undefined
}

/**
 * The first draft each keyword belongs to: validators of an older draft ignore it. The keywords draft 6 and 7
 * added (`const`, `contains`, `propertyNames`, `if`/`then`/`else`) meant nothing before and apply in drafts 4
 * and 6 as well, as in ajv.
 */
const SINCE: Readonly<Record<string, Draft>> = {
  dependentRequired: '2019-09',
  dependentSchemas: '2019-09',
  minContains: '2019-09',
  maxContains: '2019-09',
  prefixItems: '2020-12',
}

/** Keywords that need what XSD does not have (annotation results, dynamic scopes). */
const UNSUPPORTED: Readonly<Record<string, string>> = {
  unevaluatedProperties: 'depends on what the other keywords evaluated; declare additionalProperties instead',
  unevaluatedItems: 'depends on what the other keywords evaluated; declare items instead',
  $dynamicRef: 'dynamic references are not resolved; use $ref',
  $recursiveRef: 'dynamic references are not resolved; use $ref',
  propertyDependencies: 'a proposal, not yet part of the specification; use if/then',
}

/** The keywords of v1/2026 (its meta-schema); a v1 validator refuses a schema with any other, except `x-` ones. */
const V1_KEYWORDS: ReadonlySet<string> = new Set([
  ...['$schema', '$id', '$ref', '$anchor', '$dynamicRef', '$dynamicAnchor', '$vocabulary', '$comment', '$defs'],
  ...['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'dependentSchemas', 'propertyDependencies'],
  ...['prefixItems', 'items', 'contains', 'minContains', 'maxContains', 'unevaluatedItems', 'unevaluatedProperties'],
  ...['properties', 'patternProperties', 'additionalProperties', 'propertyNames', 'dependentRequired', 'required'],
  ...['type', 'const', 'enum', 'multipleOf', 'maximum', 'exclusiveMaximum', 'minimum', 'exclusiveMinimum'],
  ...['maxLength', 'minLength', 'pattern', 'maxItems', 'minItems', 'uniqueItems', 'maxProperties', 'minProperties'],
  ...['format', 'contentEncoding', 'contentMediaType', 'contentSchema'],
  ...['title', 'description', 'default', 'deprecated', 'readOnly', 'writeOnly', 'examples'],
])

const SCHEMA_MAPS = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'] as const
const SCHEMAS = [
  'additionalProperties',
  'additionalItems',
  'contains',
  'propertyNames',
  'not',
  'if',
  'then',
  'else',
] as const
const SCHEMA_LISTS = ['allOf', 'anyOf', 'oneOf', 'prefixItems'] as const

/**
 * The schema as a validator of its draft reads it: keywords of a later draft are left out (and reported), as are
 * those this package cannot express in any version. Without a draft, every keyword of every draft applies.
 */
export const forDraft = (
  schema: JsonSchemaOrBoolean,
  draft: Draft | undefined,
  report: (issue: UnsupportedKeyword) => void,
): JsonSchemaOrBoolean => {
  const index = draft === undefined ? ORDER.length : ORDER.indexOf(draft)
  const visit = (node: JsonSchemaOrBoolean, path: readonly string[]): JsonSchemaOrBoolean => {
    if (typeof node !== 'object' || node === null) return node
    const out: Record<string, unknown> = {}
    for (const [keyword, value] of Object.entries(node)) {
      if (draft === 'v1/2026' && !V1_KEYWORDS.has(keyword) && !keyword.startsWith('x-')) {
        // still read (nullable, definitions, dependencies), but the schema is not valid v1
        report({ path, keyword, message: 'not a keyword of v1/2026, whose validators refuse the schema (x- is free)' })
      }
      const since = SINCE[keyword]
      if (since !== undefined && ORDER.indexOf(since) > index) {
        report({ path, keyword, message: `not a keyword of ${draft}: ignored, as validators of that draft do` })
        continue
      }
      if (UNSUPPORTED[keyword] !== undefined) {
        report({ path, keyword, message: `not supported (${UNSUPPORTED[keyword]}); ignored` })
        continue
      }
      // 2020-12 and later: prefixItems and items replace items as an array and additionalItems
      const since2020 = index >= ORDER.indexOf('2020-12') && draft !== undefined
      if (since2020 && keyword === 'items' && Array.isArray(value)) {
        throw new Error(`${path.join('.') || '(root)'}: items as an array is not ${draft}; use prefixItems`)
      }
      if (since2020 && keyword === 'additionalItems') {
        if (draft === '2020-12') {
          report({ path, keyword, message: 'not a keyword of 2020-12 (items after prefixItems): ignored' })
        }
        continue
      }
      out[keyword] = value
    }
    for (const keyword of SCHEMA_MAPS) {
      const map = out[keyword] as Record<string, JsonSchemaOrBoolean> | undefined
      if (map === undefined) continue
      out[keyword] = Object.fromEntries(
        Object.entries(map).map(([key, sub]) => [key, visit(sub, keyword === 'properties' ? [...path, key] : path)]),
      )
    }
    for (const keyword of SCHEMAS) {
      if (out[keyword] !== undefined) out[keyword] = visit(out[keyword] as JsonSchemaOrBoolean, path)
    }
    for (const keyword of SCHEMA_LISTS) {
      const list = out[keyword] as JsonSchemaOrBoolean[] | undefined
      if (list !== undefined) out[keyword] = list.map((sub) => visit(sub, path))
    }
    if (out.items !== undefined) {
      out.items = Array.isArray(out.items)
        ? out.items.map((sub: JsonSchemaOrBoolean) => visit(sub, path))
        : visit(out.items as JsonSchemaOrBoolean, path)
    }
    if (out.dependencies !== undefined) {
      out.dependencies = Object.fromEntries(
        Object.entries(out.dependencies as Record<string, unknown>).map(([key, value]) => [
          key,
          Array.isArray(value) ? value : visit(value as JsonSchemaOrBoolean, path),
        ]),
      )
    }
    return out as JsonSchema
  }
  return visit(schema, [])
}
