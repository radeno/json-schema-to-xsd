/** A JSON Schema type name. */
export type JsonSchemaTypeName = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null'

/** A value a JSON Schema `const` or `enum` can hold. */
export type Scalar = string | number | boolean | null

/** A subschema: a schema object, or `true` (anything) / `false` (nothing). */
export type JsonSchemaOrBoolean = JsonSchema | boolean

/**
 * The JSON Schema keywords this package reads (drafts 4, 6, 7, 2019-09 and 2020-12, plus OpenAPI 3.0
 * `nullable`). Other keywords are allowed and ignored.
 */
export interface JsonSchema {
  $schema?: string
  $ref?: string
  $defs?: Record<string, JsonSchemaOrBoolean>
  definitions?: Record<string, JsonSchemaOrBoolean>

  type?: JsonSchemaTypeName | readonly JsonSchemaTypeName[]
  format?: string
  title?: string
  description?: string
  /** OpenAPI 3.0 style nullable */
  nullable?: boolean

  properties?: Record<string, JsonSchemaOrBoolean>
  required?: readonly string[]
  additionalProperties?: JsonSchemaOrBoolean
  patternProperties?: Record<string, JsonSchemaOrBoolean>
  propertyNames?: JsonSchemaOrBoolean
  minProperties?: number
  maxProperties?: number
  dependentRequired?: Record<string, readonly string[]>
  dependentSchemas?: Record<string, JsonSchemaOrBoolean>
  /** draft 4–7: an array of names (dependentRequired) or a schema (dependentSchemas) */
  dependencies?: Record<string, readonly string[] | JsonSchemaOrBoolean>

  items?: JsonSchemaOrBoolean | readonly JsonSchemaOrBoolean[]
  prefixItems?: readonly JsonSchemaOrBoolean[]
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  contains?: JsonSchemaOrBoolean
  minContains?: number
  maxContains?: number

  enum?: readonly unknown[]
  const?: unknown
  pattern?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  /** a number (draft 6+) or, together with `minimum`, a boolean (draft 4) */
  exclusiveMinimum?: number | boolean
  exclusiveMaximum?: number | boolean
  multipleOf?: number

  allOf?: readonly JsonSchemaOrBoolean[]
  anyOf?: readonly JsonSchemaOrBoolean[]
  oneOf?: readonly JsonSchemaOrBoolean[]
  not?: JsonSchemaOrBoolean
  if?: JsonSchemaOrBoolean
  then?: JsonSchemaOrBoolean
  else?: JsonSchemaOrBoolean

  [keyword: string]: unknown
}
