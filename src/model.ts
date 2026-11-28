import type { JsonSchema, JsonSchemaTypeName, Scalar } from './schema.ts'

/** The type of a single value. */
export type ValueType = 'string' | 'number' | 'integer' | 'boolean'

/** An allowed value of a choice, with the label shown to the user when the schema has one (`oneOf` + `title`). */
export interface Choice {
  readonly value: Exclude<Scalar, null>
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
}

/** An object: an element with child elements. */
export interface ObjectNode extends NodeBase {
  readonly kind: 'object'
  readonly children: readonly ModelNode[]
}

/** A single value: an element with text content. */
export interface ValueNode extends NodeBase {
  readonly kind: 'value'
  readonly type: ValueType
  readonly format?: string
  readonly constraints: ValueConstraints
  /** the only allowed values (`enum`, `oneOf` of `const`s, or `const`); empty when any value is allowed */
  readonly choices: readonly Choice[]
}

export type ModelNode = ObjectNode | ValueNode

/** The document: the children of the root object. */
export interface Model {
  readonly title?: string
  readonly description?: string
  readonly children: readonly ModelNode[]
  readonly schema: JsonSchema
}

export interface ModelOptions {
  /** XML element name of a property; the property name itself by default */
  readonly elementName?: (key: string, path: readonly string[]) => string
}

/**
 * Normalise a JSON Schema into a tree of elements, the single place where it is decided what each property is:
 * object or value, its type, format, whether it repeats, may be nil or is required, and its restrictions.
 *
 * `allOf`, `anyOf`, `oneOf` and `if`/`then`/`else` contribute their properties in that order after the object's
 * own (the XML element order); only `required` of the object itself and of `allOf` makes an element required,
 * since a conditional or alternative requirement cannot be expressed in XSD 1.0. Local `$ref`s are resolved.
 */
export const toModel = (schema: JsonSchema, options: ModelOptions = {}): Model => {
  const context: Context = { root: schema, elementName: options.elementName ?? ((key) => key), refs: [] }
  const root = resolve(schema, context)
  return {
    ...(root.title !== undefined && { title: root.title }),
    ...(root.description !== undefined && { description: root.description }),
    children: objectChildren(root, [], context, enter([], schema)),
    schema: root,
  }
}

interface Context {
  readonly root: JsonSchema
  readonly elementName: (key: string, path: readonly string[]) => string
  /** `$ref`s being resolved, to stop on recursion */
  readonly refs: string[]
}

// ---------------------------------------------------------------- composition

/** Properties and required names of an object, including those contributed by composition keywords. */
export const mergedProperties = (
  schema: JsonSchema,
  root: JsonSchema = schema,
): { properties: [string, JsonSchema][]; required: string[] } => {
  const context: Context = { root, elementName: (key) => key, refs: [] }
  return merged(resolve(schema, context), context)
}

const merged = (schema: JsonSchema, context: Context): { properties: [string, JsonSchema][]; required: string[] } => {
  const properties = new Map<string, JsonSchema>(Object.entries(schema.properties ?? {}))
  const required = [...new Set(schema.required ?? [])]
  const addMissing = (sub: JsonSchema | undefined, contributesRequired: boolean) => {
    if (!sub) return
    const inner = merged(resolve(sub, context), context)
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

const resolve = (schema: JsonSchema, context: Context): JsonSchema => {
  if (typeof schema.$ref !== 'string') return schema
  const ref = schema.$ref
  if (!ref.startsWith('#')) throw new Error(`Only local $ref is supported, got "${ref}"`)
  if (context.refs.includes(ref)) throw new Error(`Recursive $ref "${ref}" cannot become a finite XSD`)
  const target = ref
    .slice(1)
    .split('/')
    .filter(Boolean)
    .map((part) => decodeURIComponent(part).replaceAll('~1', '/').replaceAll('~0', '~'))
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], context.root)
  if (!target || typeof target !== 'object') throw new Error(`$ref "${ref}" does not point to a schema`)
  const { $ref: _ref, ...siblings } = schema
  context.refs.push(ref)
  try {
    // keywords next to $ref apply as well (2019-09+)
    return { ...resolve(target as JsonSchema, context), ...siblings }
  } finally {
    context.refs.pop()
  }
}

// ---------------------------------------------------------------- nodes

const typeNames = (schema: JsonSchema): JsonSchemaTypeName[] =>
  schema.type === undefined ? [] : Array.isArray(schema.type) ? [...schema.type] : [schema.type as JsonSchemaTypeName]

/** The type a schema describes: the first type other than `null`, inferred when no type is given. */
const typeOf = (schema: JsonSchema): Exclude<JsonSchemaTypeName, 'null'> => {
  const declared = typeNames(schema).find((type): type is Exclude<JsonSchemaTypeName, 'null'> => type !== 'null')
  if (declared) return declared
  if (definesProperties(schema)) return 'object'
  if (schema.items) return 'array'
  const sample = schema.const ?? schema.enum?.find((value) => value !== null)
  if (typeof sample === 'number') return Number.isInteger(sample) ? 'integer' : 'number'
  if (typeof sample === 'boolean') return 'boolean'
  return 'string'
}

/** The schema or one of its composition parts declares properties, so it describes an object. */
const definesProperties = (schema: JsonSchema): boolean =>
  schema.properties !== undefined ||
  [schema.then, schema.else, ...(schema.allOf ?? []), ...(schema.oneOf ?? []), ...(schema.anyOf ?? [])].some(
    (sub) => sub !== undefined && definesProperties(sub),
  )

const isNullable = (schema: JsonSchema): boolean => typeNames(schema).includes('null') || schema.nullable === true

/**
 * The `$ref`s on the way from the root to a schema. A reference that is already on the way would describe an
 * infinitely deep document, which a finite XSD built from paths cannot express.
 */
const enter = (ancestors: readonly string[], schema: JsonSchema | undefined): readonly string[] => {
  const ref = schema?.$ref
  if (typeof ref !== 'string') return ancestors
  if (ancestors.includes(ref)) throw new Error(`Recursive $ref "${ref}" cannot become a finite XSD`)
  return [...ancestors, ref]
}

const objectChildren = (
  schema: JsonSchema,
  path: readonly string[],
  context: Context,
  ancestors: readonly string[],
): ModelNode[] => {
  const { properties, required } = merged(schema, context)
  return properties.map(([key, property]) =>
    node(key, resolve(property, context), required.includes(key), path, context, enter(ancestors, property)),
  )
}

const node = (
  key: string,
  property: JsonSchema,
  required: boolean,
  parentPath: readonly string[],
  context: Context,
  ancestors: readonly string[],
): ModelNode => {
  const path = [...parentPath, key]
  const array = typeOf(property) === 'array'
  const item = array && property.items ? resolve(property.items, context) : property
  const itemAncestors = array ? enter(ancestors, property.items) : ancestors
  const base = {
    key,
    name: context.elementName(key, path),
    path,
    ...(property.title !== undefined && { title: property.title }),
    ...(property.description !== undefined && { description: property.description }),
    required,
    nullable: isNullable(item),
    array,
    ...(array && item.title !== undefined && { itemTitle: item.title }),
    minOccurs: array ? (property.minItems ?? (required ? 1 : 0)) : required ? 1 : 0,
    maxOccurs: array ? (property.maxItems ?? 'unbounded') : 1,
    schema: item,
  } as const

  const type = typeOf(item)
  if (type === 'object' || type === 'array') {
    return { ...base, kind: 'object', children: objectChildren(item, path, context, itemAncestors) }
  }
  return {
    ...base,
    kind: 'value',
    type,
    ...(item.format !== undefined && { format: item.format }),
    constraints: constraints(item),
    choices: choices(item),
  }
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

/** Allowed values: `enum`, else the `const`s of `oneOf`, else `const`; titles come from `oneOf`. */
const choices = (schema: JsonSchema): Choice[] => {
  const titles = new Map<Scalar, string>()
  const constants: Scalar[] = []
  for (const option of schema.oneOf ?? []) {
    if (option.const === undefined) continue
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
  return values
    .filter((value): value is Exclude<Scalar, null> => value !== null)
    .map((value) => {
      const title = titles.get(value)
      return title === undefined ? { value } : { value, title }
    })
}
