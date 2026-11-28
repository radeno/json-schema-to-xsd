import { type Draft, draftOf, forDraft, type UnsupportedKeyword } from './drafts.ts'
import type { JsonSchema, JsonSchemaOrBoolean, JsonSchemaTypeName } from './schema.ts'

/** The type of a single value. */
export type ValueType = 'string' | 'number' | 'integer' | 'boolean'

/** An allowed value of a choice, with the label shown to the user when the schema has one (`oneOf` + `title`). */
export interface Choice {
  readonly value: string | number | boolean
  readonly title?: string
}

/** Restrictions of a single value, normalised across drafts. */
export interface ValueConstraints {
  readonly pattern?: string
  readonly minLength?: number
  readonly maxLength?: number
  readonly minimum?: number
  readonly maximum?: number
  readonly exclusiveMinimum?: number
  readonly exclusiveMaximum?: number
  readonly multipleOf?: number
}

interface NodeBase {
  /** the property name in the JSON Schema */
  readonly key: string
  /** the XML element name */
  readonly name: string
  /** property names from the root to this node */
  readonly path: readonly string[]
  readonly title?: string
  readonly description?: string
  readonly required: boolean
  /** the element may be empty with xsi:nil="true" */
  readonly nullable: boolean
  /** an array: the element repeats, one per item */
  readonly array: boolean
  /** the title of one item of an array (`items.title`) */
  readonly itemTitle?: string
  readonly minOccurs: number
  readonly maxOccurs: number | 'unbounded'
  /** the property schema (for arrays the item schema), with `$ref` resolved */
  readonly schema: JsonSchema
  /** the property schema of an array itself (`minItems`, `uniqueItems`, …) */
  readonly arraySchema?: JsonSchema
  /** the `$ref` the schema comes from, when nothing but annotations sits next to it: such nodes share one type */
  readonly ref?: string
}

/** An object: an element with child elements. */
export interface ObjectNode extends NodeBase {
  readonly kind: 'object'
  readonly children: readonly ModelNode[]
  /** properties other than the declared ones are allowed (`additionalProperties` is not `false`) */
  readonly open: boolean
}

/** A single value: an element with text content. */
export interface ValueNode extends NodeBase {
  readonly kind: 'value'
  /** the first of `types` */
  readonly type: ValueType
  /** more than one when the value may be of several types (`type: ["string", "integer"]`) */
  readonly types: readonly ValueType[]
  readonly format?: string
  readonly constraints: ValueConstraints
  /** the only allowed values (`enum`, `oneOf` of `const`s, or `const`); empty when any value is allowed */
  readonly choices: readonly Choice[]
}

/** Any content: a `true` schema, a schema without restrictions, or values of incompatible types. */
export interface AnyNode extends NodeBase {
  readonly kind: 'any'
}

/** A recursive reference back to an ancestor reached through the same `$ref`. */
export interface RefNode extends NodeBase {
  readonly kind: 'ref'
  readonly ref: string
}

export type ModelNode = ObjectNode | ValueNode | AnyNode | RefNode

/** The document: the children of the root object. */
export interface Model {
  readonly title?: string
  readonly description?: string
  readonly children: readonly ModelNode[]
  readonly open: boolean
  readonly schema: JsonSchema
  /** the draft the schema was read as: its `$schema` or the `draft` option; undefined for all drafts together */
  readonly draft?: Draft
  /** keywords left out: not of the schema's draft, or not supported in any XSD version */
  readonly issues: readonly UnsupportedKeyword[]
}

export interface ModelOptions {
  /** XML element name of a property; the property name itself by default */
  readonly elementName?: (key: string, path: readonly string[]) => string
  /** element name of an item of an array that is itself an item of an array; `item` by default */
  readonly arrayItemName?: string
  /**
   * The JSON Schema version to read the schema as; the one its `$schema` names by default. Keywords of a later
   * version are then ignored, as validators of that version do. Without either, keywords of all versions apply.
   */
  readonly draft?: Draft
}

/**
 * Normalise a JSON Schema into a tree of elements, the single place where it is decided what each property is:
 * object, value, any content or a recursive reference; its type(s), format, whether it repeats, may be nil or
 * is required, and its restrictions.
 *
 * `if`/`then`/`else`, `allOf`, `oneOf` and `anyOf` contribute their properties in that order after the object's
 * own (the XML element order). Only `required` of the object itself and of `allOf` makes an element required;
 * the rest is kept in `schema` for outputs that can express it (XSD 1.1 assertions). Local `$ref`s are resolved;
 * a reference back to an ancestor becomes a `ref` node.
 */
export const toModel = (input: JsonSchemaOrBoolean, options: ModelOptions = {}): Model => {
  const draft = options.draft ?? (typeof input === 'object' ? draftOf(input.$schema) : undefined)
  const issues: UnsupportedKeyword[] = []
  const rootSchema = toSchema(forDraft(input, draft, (issue) => issues.push(issue)))
  const context: Context = {
    root: rootSchema,
    elementName: options.elementName ?? ((key) => key),
    arrayItemName: options.arrayItemName ?? 'item',
  }
  const { schema: root } = resolve(rootSchema, context)
  return {
    ...(root.title !== undefined && { title: root.title }),
    ...(root.description !== undefined && { description: root.description }),
    children: objectChildren(root, [], context, enter([], rootSchema)),
    open: isOpen(root),
    schema: root,
    ...(draft !== undefined && { draft }),
    issues,
  }
}

interface Context {
  readonly root: JsonSchema
  readonly elementName: (key: string, path: readonly string[]) => string
  readonly arrayItemName: string
}

/** `true` is the empty schema, `false` the schema nothing satisfies. */
const toSchema = (schema: JsonSchemaOrBoolean): JsonSchema =>
  schema === true ? {} : schema === false ? { not: {} } : schema

// ---------------------------------------------------------------- composition

/** Properties and required names of an object, including those contributed by composition keywords. */
export const mergedProperties = (
  schema: JsonSchemaOrBoolean,
  root: JsonSchemaOrBoolean = schema,
): { properties: [string, JsonSchemaOrBoolean][]; required: string[] } => {
  const context: Context = { root: toSchema(root), elementName: (key) => key, arrayItemName: 'item' }
  return merged(resolve(toSchema(schema), context).schema, context)
}

const merged = (
  schema: JsonSchema,
  context: Context,
): { properties: [string, JsonSchemaOrBoolean][]; required: string[] } => {
  const properties = new Map<string, JsonSchemaOrBoolean>(Object.entries(schema.properties ?? {}))
  const required = [...new Set(schema.required ?? [])]
  const addMissing = (sub: JsonSchemaOrBoolean | undefined, contributesRequired: boolean) => {
    if (sub === undefined || typeof sub === 'boolean') return
    const inner = merged(resolve(sub, context).schema, context)
    for (const [key, value] of inner.properties) if (!properties.has(key)) properties.set(key, value)
    if (contributesRequired) for (const key of inner.required) if (!required.includes(key)) required.push(key)
  }
  addMissing(schema.then, false)
  addMissing(schema.else, false)
  for (const sub of schema.allOf ?? []) addMissing(sub, true)
  for (const sub of schema.oneOf ?? []) addMissing(sub, false)
  for (const sub of schema.anyOf ?? []) addMissing(sub, false)
  return { properties: [...properties], required }
}

// ---------------------------------------------------------------- $ref

/** Keywords that only describe; a `$ref` with nothing else next to it keeps its own (shared) type. */
const ANNOTATIONS = new Set([
  '$ref',
  '$comment',
  'title',
  'description',
  'default',
  'examples',
  'readOnly',
  'writeOnly',
  'deprecated',
])

const resolve = (
  schema: JsonSchema,
  context: Context,
  chain: readonly string[] = [],
): { schema: JsonSchema; ref?: string } => {
  if (typeof schema.$ref !== 'string') return { schema }
  const ref = schema.$ref
  if (!ref.startsWith('#')) throw new Error(`Only local $ref is supported, got "${ref}"`)
  if (chain.includes(ref)) throw new Error(`$ref "${ref}" refers to itself`)
  const target = ref
    .slice(1)
    .split('/')
    .filter(Boolean)
    .map((part) => decodeURIComponent(part).replaceAll('~1', '/').replaceAll('~0', '~'))
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], context.root)
  if (target === undefined || (typeof target !== 'object' && typeof target !== 'boolean')) {
    throw new Error(`$ref "${ref}" does not point to a schema`)
  }
  const { $ref: _ref, ...siblings } = schema
  // keywords next to $ref apply as well (2019-09+)
  const resolved = { ...resolve(toSchema(target as JsonSchemaOrBoolean), context, [...chain, ref]).schema, ...siblings }
  return Object.keys(schema).every((keyword) => ANNOTATIONS.has(keyword))
    ? { schema: resolved, ref }
    : { schema: resolved }
}

/** The `$ref`s on the way from the root, to recognise a reference back to an ancestor. */
const enter = (ancestors: readonly string[], schema: JsonSchemaOrBoolean | undefined): readonly string[] =>
  typeof schema === 'object' && typeof schema.$ref === 'string' ? [...ancestors, schema.$ref] : ancestors

// ---------------------------------------------------------------- types

const typeNames = (schema: JsonSchema): JsonSchemaTypeName[] =>
  schema.type === undefined ? [] : Array.isArray(schema.type) ? [...schema.type] : [schema.type as JsonSchemaTypeName]

const STRING_KEYWORDS = ['pattern', 'minLength', 'maxLength', 'format'] as const
const NUMBER_KEYWORDS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'] as const

/** The schema or one of its composition parts declares properties, so it describes an object. */
const definesProperties = (schema: JsonSchema): boolean =>
  schema.properties !== undefined ||
  [schema.then, schema.else, ...(schema.allOf ?? []), ...(schema.oneOf ?? []), ...(schema.anyOf ?? [])].some(
    (sub) => typeof sub === 'object' && definesProperties(sub),
  )

const scalarType = (value: unknown): ValueType | undefined =>
  typeof value === 'string'
    ? 'string'
    : typeof value === 'boolean'
      ? 'boolean'
      : typeof value === 'number'
        ? Number.isInteger(value)
          ? 'integer'
          : 'number'
        : undefined

/** Value types without duplicates; an integer is a number, so integer goes when number is there. */
const valueTypes = (types: readonly (ValueType | undefined)[]): ValueType[] => {
  const present = new Set(types)
  return [...present]
    .filter((type): type is ValueType => type !== undefined)
    .filter((type) => !(type === 'integer' && present.has('number')))
}

/** What a schema describes: object, array, values of the given types, or anything. */
const shapeOf = (
  schema: JsonSchema,
): { kind: 'object' } | { kind: 'array' } | { kind: 'value'; types: ValueType[] } | { kind: 'any' } => {
  const declared = typeNames(schema).filter((type) => type !== 'null')
  if (declared.length === 1 && declared[0] === 'object') return { kind: 'object' }
  if (declared.length === 1 && declared[0] === 'array') return { kind: 'array' }
  if (declared.length > 0) {
    if (declared.includes('object') || declared.includes('array')) return { kind: 'any' }
    return { kind: 'value', types: valueTypes(declared as ValueType[]) }
  }
  // no type: infer it, as far as the schema restricts it
  if (definesProperties(schema)) return { kind: 'object' }
  if (schema.items !== undefined || schema.prefixItems !== undefined) return { kind: 'array' }
  const samples = schema.const !== undefined ? [schema.const] : (schema.enum ?? []).filter((value) => value !== null)
  if (samples.length > 0) {
    const types = samples.map(scalarType)
    if (types.some((type) => type === undefined)) return { kind: 'any' }
    return { kind: 'value', types: valueTypes(types) }
  }
  if (STRING_KEYWORDS.some((keyword) => schema[keyword] !== undefined)) return { kind: 'value', types: ['string'] }
  if (NUMBER_KEYWORDS.some((keyword) => schema[keyword] !== undefined)) return { kind: 'value', types: ['number'] }
  return { kind: 'any' }
}

const isNullable = (schema: JsonSchema): boolean =>
  typeNames(schema).includes('null') ||
  schema.nullable === true ||
  schema.const === null ||
  (schema.enum?.includes(null) ?? false)

/** Other properties than the declared ones are allowed. */
const isOpen = (schema: JsonSchema): boolean => schema.additionalProperties !== false

// ---------------------------------------------------------------- nodes

const objectChildren = (
  schema: JsonSchema,
  path: readonly string[],
  context: Context,
  ancestors: readonly string[],
): ModelNode[] => {
  const { properties, required } = merged(schema, context)
  return properties
    .filter(([, property]) => property !== false) // a property that must not exist has no element
    .map(([key, property]) => node(key, property, required.includes(key), path, context, ancestors))
}

const node = (
  key: string,
  property: JsonSchemaOrBoolean,
  required: boolean,
  parentPath: readonly string[],
  context: Context,
  ancestors: readonly string[],
): ModelNode => {
  const path = [...parentPath, key]
  const raw = toSchema(property)
  const name = context.elementName(key, path)

  if (typeof raw.$ref === 'string' && ancestors.includes(raw.$ref)) {
    // a reference back to an ancestor: the element uses the ancestor's type
    return {
      ...occurrence(raw, required, false),
      key,
      name,
      path,
      required,
      nullable: false,
      array: false,
      schema: raw,
      kind: 'ref',
      ref: raw.$ref,
    }
  }

  const { schema: resolved, ref } = resolve(raw, context)
  const inner = enter(ancestors, raw)
  const array = shapeOf(resolved).kind === 'array'
  const itemsSchema = array ? itemSchema(resolved) : undefined
  const { schema: item, ref: itemRef } = itemsSchema ? resolve(itemsSchema, context) : { schema: resolved, ref }
  const itemAncestors = itemsSchema ? enter(inner, itemsSchema) : inner
  const nodeRef = array ? itemRef : ref

  const base = {
    key,
    name,
    path,
    ...(resolved.title !== undefined && { title: resolved.title }),
    ...(resolved.description !== undefined && { description: resolved.description }),
    required,
    nullable: isNullable(item),
    array,
    ...(array && item.title !== undefined && { itemTitle: item.title }),
    ...occurrence(resolved, required, array),
    schema: item,
    ...(array && { arraySchema: resolved }),
    ...(nodeRef !== undefined && { ref: nodeRef }),
  }

  if (array && itemsSchema === undefined) return { ...base, kind: 'any' }

  // items that refer back to an ancestor: each item element uses the ancestor's type
  if (array && itemsSchema !== undefined && typeof itemsSchema.$ref === 'string' && inner.includes(itemsSchema.$ref)) {
    return { ...base, kind: 'ref', ref: itemsSchema.$ref }
  }

  const shape = shapeOf(item)
  switch (shape.kind) {
    case 'object':
      return {
        ...base,
        kind: 'object',
        children: objectChildren(item, path, context, itemAncestors),
        open: isOpen(item),
      }
    case 'array':
      // an item that is itself an array: one element per item, holding the inner items
      return {
        ...base,
        kind: 'object',
        open: false,
        children: [node(context.arrayItemName, item, false, path, context, itemAncestors)],
      }
    case 'any':
      return { ...base, kind: 'any' }
    case 'value':
      return {
        ...base,
        kind: 'value',
        type: shape.types[0] as ValueType,
        types: shape.types,
        ...(item.format !== undefined && { format: item.format }),
        constraints: constraints(item),
        choices: choices(item),
      }
  }
}

/** The schema of one item; undefined when items may be anything (no `items`, `items: true`, or a tuple). */
const itemSchema = (array: JsonSchema): JsonSchema | undefined => {
  if (array.prefixItems !== undefined || Array.isArray(array.items)) return undefined
  if (array.items === undefined || array.items === true) return undefined
  return toSchema(array.items as JsonSchemaOrBoolean)
}

/** minOccurs/maxOccurs: an array occurs as many times as it has items, anything else once. */
const occurrence = (
  schema: JsonSchema,
  required: boolean,
  array: boolean,
): { minOccurs: number; maxOccurs: number | 'unbounded' } => {
  if (!array) return { minOccurs: required ? 1 : 0, maxOccurs: 1 }
  // items: false allows only an empty array
  if (schema.items === false && schema.prefixItems === undefined) return { minOccurs: 0, maxOccurs: 0 }
  // XML cannot tell a missing array from an empty one: minItems can only be enforced when the array is required
  return { minOccurs: required ? (schema.minItems ?? 0) : 0, maxOccurs: schema.maxItems ?? 'unbounded' }
}

const constraints = (schema: JsonSchema): ValueConstraints => {
  const { pattern, minLength, maxLength, minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf } = schema
  // draft 4: a boolean exclusiveMinimum turns minimum into an exclusive bound
  const lower =
    exclusiveMinimum === true && minimum !== undefined
      ? { exclusiveMinimum: minimum }
      : {
          ...(minimum !== undefined && { minimum }),
          ...(typeof exclusiveMinimum === 'number' && { exclusiveMinimum }),
        }
  const upper =
    exclusiveMaximum === true && maximum !== undefined
      ? { exclusiveMaximum: maximum }
      : {
          ...(maximum !== undefined && { maximum }),
          ...(typeof exclusiveMaximum === 'number' && { exclusiveMaximum }),
        }
  return {
    ...(pattern !== undefined && { pattern }),
    ...(minLength !== undefined && { minLength }),
    ...(maxLength !== undefined && { maxLength }),
    ...lower,
    ...upper,
    ...(multipleOf !== undefined && { multipleOf }),
  }
}

const isScalar = (value: unknown): value is string | number | boolean =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'

/** Allowed values: `enum`, else the `const`s of `oneOf`, else `const`; titles come from `oneOf`. */
const choices = (schema: JsonSchema): Choice[] => {
  const titles = new Map<unknown, string>()
  const constants: unknown[] = []
  for (const option of schema.oneOf ?? []) {
    if (typeof option !== 'object' || option.const === undefined) continue
    constants.push(option.const)
    if (option.title !== undefined) titles.set(option.const, option.title)
  }
  const values = schema.enum?.length
    ? schema.enum
    : constants.length
      ? constants
      : schema.const !== undefined
        ? [schema.const]
        : []
  return values.filter(isScalar).map((value) => {
    const title = titles.get(value)
    return title === undefined ? { value } : { value, title }
  })
}
