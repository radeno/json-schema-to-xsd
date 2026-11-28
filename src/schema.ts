/** A JSON Schema type name. */
export type JsonSchemaTypeName = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null'

/** A value a JSON Schema `const` or `enum` can hold, as far as XML can carry it. */
export type Scalar = string | number | boolean | null

/**
 * The JSON Schema keywords this package reads (drafts 4, 6, 7, 2019-09 and 2020-12, plus OpenAPI 3.0
 * `nullable`). Other keywords are allowed and ignored.
 */
export interface JsonSchema {
  $ref?: string
  $defs?: Record<string, JsonSchema>
  definitions?: Record<string, JsonSchema>

  type?: JsonSchemaTypeName | readonly JsonSchemaTypeName[]
  format?: string
  title?: string
  description?: string
  /** OpenAPI 3.0 style nullable */
  nullable?: boolean

  properties?: Record<string, JsonSchema>
  required?: readonly string[]
  items?: JsonSchema
  minItems?: number
  maxItems?: number

  enum?: readonly Scalar[]
  const?: Scalar
  pattern?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  /** a number (draft 6+) or, together with `minimum`, a boolean (draft 4) */
  exclusiveMinimum?: number | boolean
  exclusiveMaximum?: number | boolean
  multipleOf?: number

  allOf?: readonly JsonSchema[]
  anyOf?: readonly JsonSchema[]
  oneOf?: readonly JsonSchema[]
  if?: JsonSchema
  then?: JsonSchema
  else?: JsonSchema

  [keyword: string]: unknown
}
