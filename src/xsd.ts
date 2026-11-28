import { type Model, type ModelNode, type ModelOptions, type ObjectNode, toModel, type ValueNode } from './model.ts'
import type { JsonSchema } from './schema.ts'
import { element, serialize, type XmlElement } from './xml.ts'

/** A built-in XSD type this package maps to. */
type BuiltinType =
  | 'xs:string'
  | 'xs:decimal'
  | 'xs:integer'
  | 'xs:boolean'
  | 'xs:date'
  | 'xs:time'
  | 'xs:dateTime'
  | 'xs:anyURI'

/** The XSD type for a JSON Schema `format`. */
export interface XsdFormat {
  /** the type name used for the element */
  readonly type: string
  /**
   * The built-in type the custom type restricts, which decides which facets can be added (e.g. `xs:string`
   * for a custom e-mail type allows a length). Omit for a complex type: then no restriction is added at all.
   */
  readonly base?: BuiltinType
}

export interface XsdOptions extends ModelOptions {
  /**
   * XSD types for formats, on top of the defaults (`date`, `time`, `date-time`, `uri`). A string is a built-in
   * type or a simple type derived from `xs:string`.
   */
  readonly formats?: Readonly<Record<string, string | XsdFormat>>
  /** name of the type for the element at `path`; PascalCase of the path + `Type` by default */
  readonly typeName?: (path: readonly string[]) => string
  /** name of the type of the root object; `RootType` by default */
  readonly rootTypeName?: string
}

export interface XsdDocumentOptions extends XsdOptions {
  /** name of the root element; `root` by default */
  readonly rootElement?: string
  /** target namespace; elements are qualified in it */
  readonly targetNamespace?: string
  /** indentation of the document; two spaces by default, `''` for one line */
  readonly indent?: string
}

const DEFAULT_FORMATS: Readonly<Record<string, XsdFormat>> = {
  date: { type: 'xs:date', base: 'xs:date' },
  time: { type: 'xs:time', base: 'xs:time' },
  'date-time': { type: 'xs:dateTime', base: 'xs:dateTime' },
  uri: { type: 'xs:anyURI', base: 'xs:anyURI' },
}

const upperFirst = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1)
const defaultTypeName = (path: readonly string[]): string => `${path.map(upperFirst).join('')}Type`

/**
 * The type definitions of a model: a complex type per object, a simple type per restricted value, and the
 * root type last, all on one line. For embedding into a schema of your own; see `toXsd` for a whole document.
 *
 * Elements are an `xs:sequence` in property order. Definitions follow the document: each simple type where its
 * value is, each complex type after its children.
 */
export const toXsdTypes = (model: Model, options: XsdOptions = {}): string => serialize(definitions(model, options))

/** A complete XSD document for a model, with a root element. */
export const toXsd = (model: Model, options: XsdDocumentOptions = {}): string => {
  const rootTypeName = options.rootTypeName ?? 'RootType'
  const namespace = options.targetNamespace
  const schema = element(
    'xs:schema',
    [
      ['xmlns:xs', 'http://www.w3.org/2001/XMLSchema'],
      ['targetNamespace', namespace],
      ['xmlns', namespace],
      ['elementFormDefault', namespace === undefined ? undefined : 'qualified'],
    ],
    [
      element('xs:element', [
        ['name', options.rootElement ?? 'root'],
        ['type', rootTypeName],
      ]),
      ...definitions(model, { ...options, rootTypeName }),
    ],
  )
  const indent = options.indent ?? '  '
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serialize(schema, indent === '' ? undefined : indent)}`
}

/** JSON Schema straight to a complete XSD document. */
export const jsonSchemaToXsd = (schema: JsonSchema, options: XsdDocumentOptions = {}): string =>
  toXsd(toModel(schema, options), options)

// ---------------------------------------------------------------- definitions

const definitions = (model: Model, options: XsdOptions): XmlElement[] => {
  const formats = { ...DEFAULT_FORMATS, ...normaliseFormats(options.formats ?? {}) }
  const typeName = options.typeName ?? defaultTypeName
  const out: XmlElement[] = []
  const defined = new Map<string, string>()

  const define = (name: string, path: readonly string[], definition: XmlElement) => {
    const where = path.join('.') || '(root)'
    const previous = defined.get(name)
    if (previous !== undefined && previous !== where) {
      throw new Error(`Type name "${name}" is produced by both "${previous}" and "${where}"; pass a typeName option`)
    }
    if (previous === undefined) {
      defined.set(name, where)
      out.push(definition)
    }
  }

  const complexType = (name: string, path: readonly string[], children: readonly ModelNode[]) => {
    const elements = children.map((child) => {
      if (child.kind === 'object') {
        const childType = typeName(child.path)
        complexType(childType, child.path, child.children)
        return elementOf(child, childType)
      }
      const { type, facets } = valueType(child, formats)
      if (facets.length === 0) return elementOf(child, type)
      const childType = typeName(child.path)
      define(
        childType,
        child.path,
        element('xs:simpleType', [['name', childType]], [element('xs:restriction', [['base', type]], facets)]),
      )
      return elementOf(child, childType)
    })
    define(name, path, element('xs:complexType', [['name', name]], [element('xs:sequence', [], elements)]))
  }

  complexType(options.rootTypeName ?? 'RootType', [], model.children)
  return out
}

const elementOf = (node: ObjectNode | ValueNode, type: string): XmlElement =>
  element('xs:element', [
    ['name', node.name],
    ['type', type],
    ['minOccurs', node.minOccurs],
    ['maxOccurs', node.maxOccurs],
    ['nillable', node.nullable ? 'true' : undefined],
  ])

const normaliseFormats = (formats: Readonly<Record<string, string | XsdFormat>>): Record<string, XsdFormat> =>
  Object.fromEntries(
    Object.entries(formats).map(([format, value]) => [
      format,
      typeof value === 'string'
        ? { type: value, base: value.startsWith('xs:') ? (value as BuiltinType) : 'xs:string' }
        : value,
    ]),
  )

// ---------------------------------------------------------------- facets

const STRING_LIKE: readonly string[] = ['xs:string', 'xs:anyURI']
const NUMERIC: readonly string[] = ['xs:decimal', 'xs:integer']

/** The type of a value before restrictions and the facets that restrict it, in a fixed order. */
const valueType = (
  node: ValueNode,
  formats: Readonly<Record<string, XsdFormat>>,
): { type: string; facets: XmlElement[] } => {
  const format = node.type === 'string' && node.format !== undefined ? formats[node.format] : undefined
  const type = format?.type ?? BASE[node.type]
  const base = format ? format.base : BASE[node.type]
  // a complex type cannot be restricted
  if (base === undefined) return { type, facets: [] }

  const facet = (name: string, value: string | number | boolean) => element(`xs:${name}`, [['value', value]])
  const facets: XmlElement[] = []
  const { choices, constraints: c } = node

  if (base === 'xs:boolean') {
    // xs:boolean allows no xs:enumeration, only xs:pattern: match the lexical forms of the allowed values
    if (choices.length > 0)
      facets.push(
        facet('pattern', choices.map(({ value }) => (String(value) === 'true' ? 'true|1' : 'false|0')).join('|')),
      )
    return { type, facets }
  }

  for (const { value } of choices) facets.push(facet('enumeration', value))
  if (c.pattern !== undefined) facets.push(facet('pattern', xsdPattern(c.pattern)))
  if (STRING_LIKE.includes(base)) {
    if (c.minLength !== undefined) facets.push(facet('minLength', c.minLength))
    if (c.maxLength !== undefined) facets.push(facet('maxLength', c.maxLength))
  }
  if (NUMERIC.includes(base)) {
    if (c.exclusiveMinimum !== undefined) facets.push(facet('minExclusive', c.exclusiveMinimum))
    else if (c.minimum !== undefined) facets.push(facet('minInclusive', c.minimum))
    if (c.exclusiveMaximum !== undefined) facets.push(facet('maxExclusive', c.exclusiveMaximum))
    else if (c.maximum !== undefined) facets.push(facet('maxInclusive', c.maximum))
    const digits = base === 'xs:decimal' && c.multipleOf !== undefined ? decimalPlaces(c.multipleOf) : undefined
    if (digits !== undefined) facets.push(facet('fractionDigits', digits))
  }
  return { type, facets }
}

const BASE: Readonly<Record<ValueNode['type'], BuiltinType>> = {
  string: 'xs:string',
  number: 'xs:decimal',
  integer: 'xs:integer',
  boolean: 'xs:boolean',
}

/** multipleOf 0.1, 0.01, ... is a number of decimal places; other steps have no XSD 1.0 facet. */
const decimalPlaces = (multipleOf: number): number | undefined => {
  if (!(multipleOf > 0 && multipleOf < 1)) return undefined
  const digits = Math.round(-Math.log10(multipleOf))
  return Math.abs(10 ** -digits - multipleOf) < 1e-12 ? digits : undefined
}

/**
 * An XSD pattern always matches the whole value and has no anchors, so `^` and `$` would be taken literally.
 * Write JSON Schema patterns as `^…$` (validators of JSON Schema search for a match anywhere); this drops a
 * leading `^` and a trailing unescaped `$`.
 */
export const xsdPattern = (pattern: string): string => {
  const withoutStart = pattern.startsWith('^') ? pattern.slice(1) : pattern
  return /(^|[^\\])(\\\\)*\$$/.test(withoutStart) ? withoutStart.slice(0, -1) : withoutStart
}
