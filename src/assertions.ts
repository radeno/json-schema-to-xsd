import type { ModelNode } from './model.ts'
import { xsdPattern } from './pattern.ts'
import type { JsonSchema, JsonSchemaOrBoolean } from './schema.ts'

/**
 * XPath 2.0 tests for XSD 1.1 assertions: "does the element (or the elements) at this expression satisfy this
 * subschema". Assertions run with xpathDefaultNamespace="##targetNamespace", so element names need no prefix;
 * `xsi` must be bound in the schema (for nil).
 *
 * XML text has no JSON type: a type is checked by what the text can be read as (`castable as xs:decimal` for a
 * number), and each keyword applies to its own type as in JSON Schema (a pattern to strings, a minimum to
 * numbers, properties to objects).
 */
export interface AssertionContext {
  /** XML element name of a property, at a path */
  readonly elementName: (key: string, path: readonly string[]) => string
  /** called for a keyword that has no XPath form here; it is then not checked */
  readonly unsupported: (keyword: string, message: string) => void
  /** a new XPath variable name ($v1, $v2, …), unique within one assertion */
  readonly variable: () => string
}

const TRUE = 'true()'
const FALSE = 'false()'

const and = (tests: readonly string[]): string => {
  const parts = tests.filter((test) => test !== TRUE)
  if (parts.includes(FALSE)) return FALSE
  return parts.length === 0
    ? TRUE
    : parts.length === 1
      ? (parts[0] as string)
      : parts.map((p) => `(${p})`).join(' and ')
}

const or = (tests: readonly string[]): string => {
  const parts = tests.filter((test) => test !== FALSE)
  if (parts.includes(TRUE)) return TRUE
  return parts.length === 0
    ? FALSE
    : parts.length === 1
      ? (parts[0] as string)
      : parts.map((p) => `(${p})`).join(' or ')
}

const not = (test: string): string => (test === TRUE ? FALSE : test === FALSE ? TRUE : `not(${test})`)

/** An XPath string literal. */
const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`

const nil = (element: string): string => `(${element}/@xsi:nil = ('true', '1'))`
const isNumber = (element: string): string => `(string(${element}) castable as xs:decimal)`
const isInteger = (element: string): string => `(string(${element}) castable as xs:integer)`
const isBoolean = (element: string): string => `(string(${element}) = ('true', 'false', '1', '0'))`
const hasChildren = (element: string): string => `exists(${element}/*)`

const OBJECT_KEYWORDS = [
  'properties',
  'required',
  'additionalProperties',
  'patternProperties',
  'propertyNames',
  'minProperties',
  'maxProperties',
  'dependentRequired',
  'dependentSchemas',
  'dependencies',
] as const

/**
 * Does the element `element` satisfy `schema`? `node` is its model node when known (to name and shape its
 * children); `path` the property path for element names.
 */
export const elementTest = (
  schema: JsonSchemaOrBoolean,
  element: string,
  node: ModelNode | undefined,
  path: readonly string[],
  context: AssertionContext,
): string => {
  if (schema === true) return TRUE
  if (schema === false) return FALSE
  const children = node?.kind === 'object' ? node.children : undefined
  const looksLikeObject = node?.kind === 'object' || OBJECT_KEYWORDS.some((keyword) => schema[keyword] !== undefined)
  return and([
    typeTest(schema, element),
    constTest(schema, element),
    looksLikeObject ? objectTest(schema, element, children, path, context) : valueTest(schema, element, context),
    composition(schema, element, node, path, context),
  ])
}

/** `type`: what the text (or the children) can be read as. */
const typeTest = (schema: JsonSchema, element: string): string => {
  if (schema.type === undefined) return TRUE
  const types = Array.isArray(schema.type) ? schema.type : [schema.type]
  return or(
    types.map((type) => {
      switch (type) {
        case 'null':
          return nil(element)
        case 'object':
        case 'array':
          return not(nil(element))
        case 'string':
          return and([not(nil(element)), not(hasChildren(element))])
        case 'number':
          return isNumber(element)
        case 'integer':
          return isInteger(element)
        case 'boolean':
          return isBoolean(element)
        default:
          return TRUE
      }
    }),
  )
}

const valueEquals = (value: unknown, element: string): string | undefined => {
  if (value === null) return nil(element)
  if (typeof value === 'string') return `(string(${element}) = ${literal(value)})`
  if (typeof value === 'number') return `(${isNumber(element)} and xs:decimal(string(${element})) = ${value})`
  if (typeof value === 'boolean') return `(string(${element}) = ${value ? "('true', '1')" : "('false', '0')"})`
  return undefined
}

const constTest = (schema: JsonSchema, element: string): string => {
  const values = schema.const !== undefined ? [schema.const] : schema.enum
  if (values === undefined) return TRUE
  const tests = values.map((value) => valueEquals(value, element))
  return or(tests.map((test) => test ?? FALSE))
}

/** Keywords of strings and numbers; each applies only when the value is of its type. */
const valueTest = (schema: JsonSchema, element: string, context: AssertionContext): string => {
  const isString = and([not(nil(element)), not(hasChildren(element))])
  const text = `string(${element})`
  const number = `xs:decimal(string(${element}))`
  const whenString = (test: string) => or([not(isString), test])
  const whenNumber = (test: string) => or([not(isNumber(element)), test])
  const tests: string[] = []
  if (schema.pattern !== undefined)
    tests.push(whenString(`matches(${text}, ${literal(`^(${xsdPattern(schema.pattern)})$`)})`))
  if (schema.minLength !== undefined) tests.push(whenString(`string-length(${text}) ge ${schema.minLength}`))
  if (schema.maxLength !== undefined) tests.push(whenString(`string-length(${text}) le ${schema.maxLength}`))
  if (typeof schema.exclusiveMinimum === 'number') tests.push(whenNumber(`${number} gt ${schema.exclusiveMinimum}`))
  else if (schema.minimum !== undefined) {
    tests.push(whenNumber(`${number} ${schema.exclusiveMinimum === true ? 'gt' : 'ge'} ${schema.minimum}`))
  }
  if (typeof schema.exclusiveMaximum === 'number') tests.push(whenNumber(`${number} lt ${schema.exclusiveMaximum}`))
  else if (schema.maximum !== undefined) {
    tests.push(whenNumber(`${number} ${schema.exclusiveMaximum === true ? 'lt' : 'le'} ${schema.maximum}`))
  }
  if (schema.multipleOf !== undefined) tests.push(whenNumber(`${number} mod ${schema.multipleOf} eq 0`))
  if (schema.format !== undefined)
    context.unsupported('format', `format "${schema.format}" is not checked inside a condition`)
  return and(tests)
}

/** Keywords of objects: properties, required, other properties, counts, dependencies. */
export const objectTest = (
  schema: JsonSchema,
  element: string,
  children: readonly ModelNode[] | undefined,
  path: readonly string[],
  context: AssertionContext,
): string => {
  const child = (key: string) => children?.find((c) => c.key === key)
  const name = (key: string) => child(key)?.name ?? context.elementName(key, [...path, key])
  const at = (key: string) => (element === '.' ? name(key) : `${element}/${name(key)}`)
  // the object's elements and the properties of this subschema are not "other" properties
  const declared = [
    ...new Set([...(children ?? []).map((c) => c.name), ...Object.keys(schema.properties ?? {}).map(name)]),
  ]
  const tests: string[] = []

  for (const key of schema.required ?? []) tests.push(`exists(${at(key)})`)
  for (const [key, sub] of Object.entries(schema.properties ?? {})) {
    tests.push(propertyTest(sub, at(key), child(key), [...path, key], context))
  }

  const all = element === '.' ? '*' : `${element}/*`
  const known = declared.length > 0 ? `local-name() = (${declared.map(literal).join(', ')})` : FALSE
  const patterns = Object.keys(schema.patternProperties ?? {}).map(
    (pattern) => `matches(local-name(), ${literal(`^(${xsdPattern(pattern)})$`)})`,
  )
  for (const [pattern, sub] of Object.entries(schema.patternProperties ?? {})) {
    const v = context.variable()
    tests.push(
      `every ${v} in ${all}[matches(local-name(), ${literal(`^(${xsdPattern(pattern)})$`)})] satisfies ${paren(elementTest(sub, v, undefined, path, context))}`,
    )
  }
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== true) {
    const v = context.variable()
    const others = `${all}[not(${or([known, ...patterns])})]`
    tests.push(
      schema.additionalProperties === false
        ? `empty(${others})`
        : `every ${v} in ${others} satisfies ${paren(elementTest(schema.additionalProperties, v, undefined, path, context))}`,
    )
  }
  if (schema.propertyNames !== undefined) {
    const v = context.variable()
    tests.push(`every ${v} in ${all} satisfies ${paren(nameTest(schema.propertyNames, `local-name(${v})`, context))}`)
  }
  if (schema.minProperties !== undefined) tests.push(`count(${all}) ge ${schema.minProperties}`)
  if (schema.maxProperties !== undefined) tests.push(`count(${all}) le ${schema.maxProperties}`)

  const dependentRequired: Record<string, readonly string[]> = { ...schema.dependentRequired }
  const dependentSchemas: Record<string, JsonSchemaOrBoolean> = { ...schema.dependentSchemas }
  for (const [key, value] of Object.entries(schema.dependencies ?? {})) {
    if (Array.isArray(value)) dependentRequired[key] = value as readonly string[]
    else dependentSchemas[key] = value as JsonSchemaOrBoolean
  }
  for (const [key, required] of Object.entries(dependentRequired)) {
    tests.push(or([`empty(${at(key)})`, and(required.map((other) => `exists(${at(other)})`))]))
  }
  for (const [key, sub] of Object.entries(dependentSchemas)) {
    tests.push(or([`empty(${at(key)})`, elementTest(sub, element, undefined, path, context)]))
  }
  return and(tests)
}

/** A property: every occurrence satisfies the schema; an array schema applies to the occurrences together. */
const propertyTest = (
  schema: JsonSchemaOrBoolean,
  occurrences: string,
  node: ModelNode | undefined,
  path: readonly string[],
  context: AssertionContext,
): string => {
  if (schema === true) return TRUE
  if (schema === false) return `empty(${occurrences})`
  const isArray =
    node?.array ?? (schema.type === 'array' || schema.items !== undefined || schema.prefixItems !== undefined)
  if (isArray) return arrayTest(schema, occurrences, node, path, context)
  const v = context.variable()
  const test = elementTest(schema, v, node, path, context)
  return test === TRUE ? TRUE : `every ${v} in ${occurrences} satisfies ${paren(test)}`
}

/** Keywords of arrays, on the sequence of item elements. */
export const arrayTest = (
  schema: JsonSchema,
  items: string,
  node: ModelNode | undefined,
  path: readonly string[],
  context: AssertionContext,
): string => {
  const tests: string[] = []
  const count = `count(${items})`
  if (schema.minItems !== undefined) tests.push(`${count} ge ${schema.minItems}`)
  if (schema.maxItems !== undefined) tests.push(`${count} le ${schema.maxItems}`)
  const prefix = schema.prefixItems ?? (Array.isArray(schema.items) ? (schema.items as JsonSchemaOrBoolean[]) : [])
  prefix.forEach((sub, index) => {
    const item = `(${items})[${index + 1}]`
    tests.push(or([`empty(${item})`, elementTest(sub, item, undefined, path, context)]))
  })
  const rest = Array.isArray(schema.items) ? schema.additionalItems : schema.items
  if (rest !== undefined && rest !== true) {
    const v = context.variable()
    const after = prefix.length > 0 ? `(${items})[position() gt ${prefix.length}]` : items
    tests.push(
      rest === false
        ? `empty(${after})`
        : `every ${v} in ${after} satisfies ${paren(elementTest(rest as JsonSchemaOrBoolean, v, node, path, context))}`,
    )
  }
  if (schema.contains !== undefined) {
    const v = context.variable()
    const matching = `count(for ${v} in ${items} return (if (${elementTest(schema.contains, v, undefined, path, context)}) then 1 else ()))`
    tests.push(`${matching} ge ${schema.minContains ?? 1}`)
    if (schema.maxContains !== undefined) tests.push(`${matching} le ${schema.maxContains}`)
  }
  if (schema.uniqueItems === true) {
    const a = context.variable()
    const b = context.variable()
    tests.push(
      `every ${a} in 1 to ${count} satisfies every ${b} in (${a} + 1) to ${count} satisfies not(deep-equal((${items})[${a}], (${items})[${b}]))`,
    )
  }
  return and(tests)
}

/** `propertyNames`: a schema for the name, a string. */
const nameTest = (schema: JsonSchemaOrBoolean, name: string, context: AssertionContext): string => {
  if (typeof schema === 'boolean') return schema ? TRUE : FALSE
  const tests: string[] = []
  if (schema.pattern !== undefined) tests.push(`matches(${name}, ${literal(`^(${xsdPattern(schema.pattern)})$`)})`)
  if (schema.minLength !== undefined) tests.push(`string-length(${name}) ge ${schema.minLength}`)
  if (schema.maxLength !== undefined) tests.push(`string-length(${name}) le ${schema.maxLength}`)
  const values = schema.const !== undefined ? [schema.const] : schema.enum
  if (values !== undefined)
    tests.push(or(values.map((value) => (typeof value === 'string' ? `${name} = ${literal(value)}` : FALSE))))
  if (schema.not !== undefined) tests.push(not(nameTest(schema.not, name, context)))
  for (const sub of schema.allOf ?? []) tests.push(nameTest(sub, name, context))
  if (schema.anyOf) tests.push(or(schema.anyOf.map((sub) => nameTest(sub, name, context))))
  return and(tests)
}

/** `allOf`, `anyOf`, `oneOf`, `not`, `if`/`then`/`else` on the same element. */
const composition = (
  schema: JsonSchema,
  element: string,
  node: ModelNode | undefined,
  path: readonly string[],
  context: AssertionContext,
): string => {
  const test = (sub: JsonSchemaOrBoolean) => elementTest(sub, element, node, path, context)
  const tests: string[] = []
  for (const sub of schema.allOf ?? []) tests.push(test(sub))
  if (schema.anyOf) tests.push(or(schema.anyOf.map(test)))
  if (schema.oneOf) {
    const alternatives = schema.oneOf.map(test)
    tests.push(`(${alternatives.map((a) => `(if (${a}) then 1 else 0)`).join(' + ')}) eq 1`)
  }
  if (schema.not !== undefined) tests.push(not(test(schema.not)))
  if (schema.if !== undefined) {
    const condition = test(schema.if)
    const then = schema.then === undefined ? TRUE : test(schema.then)
    const otherwise = schema.else === undefined ? TRUE : test(schema.else)
    if (then !== TRUE || otherwise !== TRUE) tests.push(`if (${condition}) then (${then}) else (${otherwise})`)
  }
  return and(tests)
}

const paren = (test: string): string => `(${test})`
