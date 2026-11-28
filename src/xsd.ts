import { type AssertionContext, arrayTest, elementTest, objectTest } from './assertions.ts'
import { type BuiltinType, DEFAULT_FORMATS, type XsdFormat } from './formats.ts'
import {
  type Choice,
  type Model,
  type ModelNode,
  type ModelOptions,
  toModel,
  type ValueNode,
  type ValueType,
} from './model.ts'
import { PatternError, xsdPattern } from './pattern.ts'
import type { JsonSchema, JsonSchemaOrBoolean } from './schema.ts'
import { element, serialize, type XmlElement } from './xml.ts'

/** A part of the JSON Schema the XSD cannot express; the XSD then accepts more than the JSON Schema. */
export interface UnsupportedKeyword {
  /** property names from the root to the object or value the keyword belongs to */
  readonly path: readonly string[]
  readonly keyword: string
  readonly message: string
}

export interface XsdOptions extends ModelOptions {
  /**
   * XSD types for formats, replacing the defaults per format (see `DEFAULT_FORMATS`). A string is a built-in
   * type, or a simple type of yours derived from `xs:string`.
   */
  readonly formats?: Readonly<Record<string, string | XsdFormat>>
  /** name of the type for the element at `path`; PascalCase of the path + `Type` by default */
  readonly typeName?: (path: readonly string[]) => string
  /** name of the type of the root object; `RootType` by default */
  readonly rootTypeName?: string
  /** write `title`/`description` and choice titles as `xs:annotation/xs:documentation` */
  readonly documentation?: boolean
  /**
   * Prefix bound to the target namespace, for the XPath of identity constraints (`uniqueItems`), which does not
   * see a default namespace. `toXsd` declares it; when embedding, declare it in your schema.
   */
  readonly namespacePrefix?: string
  /** called for each part of the schema the XSD cannot express */
  readonly onUnsupported?: (issue: UnsupportedKeyword) => void
  /**
   * `1.1` adds what XSD 1.0 cannot say: assertions (`xs:assert`, XPath 2.0) for conditions, alternatives,
   * dependencies, property counts, `contains`, tuples, any `multipleOf`, unique objects, and open content for
   * objects that allow other properties. `1.0` by default; few validators support 1.1 (Xerces-J, Saxon-EE).
   */
  readonly version?: '1.0' | '1.1'
}

export interface XsdDocumentOptions extends XsdOptions {
  /** name of the root element; `root` by default */
  readonly rootElement?: string
  /** target namespace; elements are qualified in it */
  readonly targetNamespace?: string
  /** indentation of the document; two spaces by default, `''` for one line */
  readonly indent?: string
}

/** The parts of an XSD for a model, for embedding into a schema of your own. */
export interface XsdParts {
  /** the type definitions, root type last, on one line */
  readonly types: string
  /** identity constraints (`xs:unique`) for the root element declaration, which is yours when embedding */
  readonly rootConstraints: string
}

/**
 * The type definitions of a model: a complex type per object, a simple type per restricted value, and the
 * root type last, all on one line. For embedding into a schema of your own; see `toXsd` for a whole document.
 *
 * Elements are an `xs:sequence` in property order. Definitions follow the document: each simple type where its
 * value is, each complex type after its children.
 */
export const toXsdTypes = (model: Model, options: XsdOptions = {}): string => toXsdParts(model, options).types

/** The type definitions and the root element's identity constraints. */
export const toXsdParts = (model: Model, options: XsdOptions = {}): XsdParts => {
  const { types, rootConstraints } = build(model, options)
  return { types: serialize(types), rootConstraints: serialize(rootConstraints) }
}

/** A complete XSD document for a model, with a root element. */
export const toXsd = (model: Model, options: XsdDocumentOptions = {}): string => {
  const namespace = options.targetNamespace
  const prefix = namespace === undefined ? undefined : (options.namespacePrefix ?? 'tns')
  const { types, rootConstraints } = build(model, {
    ...options,
    ...(prefix !== undefined && { namespacePrefix: prefix }),
  })
  const schema = element(
    'xs:schema',
    [
      ['xmlns:xs', 'http://www.w3.org/2001/XMLSchema'],
      ['targetNamespace', namespace],
      ['xmlns', namespace],
      ...(prefix !== undefined ? ([[`xmlns:${prefix}`, namespace]] as const) : []),
      ['elementFormDefault', namespace === undefined ? undefined : 'qualified'],
      ...(options.version === '1.1'
        ? ([
            ['xmlns:vc', 'http://www.w3.org/2007/XMLSchema-versioning'],
            ['vc:minVersion', '1.1'],
            ['xmlns:xsi', 'http://www.w3.org/2001/XMLSchema-instance'],
          ] as const)
        : []),
    ],
    [
      element(
        'xs:element',
        [
          ['name', options.rootElement ?? 'root'],
          ['type', options.rootTypeName ?? 'RootType'],
        ],
        [...documentation(options, model.title, model.description), ...rootConstraints],
      ),
      ...types,
    ],
  )
  const indent = options.indent ?? '  '
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serialize(schema, indent === '' ? undefined : indent)}`
}

/** JSON Schema straight to a complete XSD document. */
export const jsonSchemaToXsd = (schema: JsonSchemaOrBoolean, options: XsdDocumentOptions = {}): string =>
  toXsd(toModel(schema, options), options)

// ---------------------------------------------------------------- definitions

const upperFirst = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1)
const defaultTypeName = (path: readonly string[]): string => `${path.map(upperFirst).join('')}Type`
/** `#/$defs/postal-address` → `PostalAddressType` */
const refTypeName = (ref: string): string =>
  `${(ref.split('/').at(-1) ?? 'Ref')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(upperFirst)
    .join('')}Type`

type Report = (issue: UnsupportedKeyword) => void

const build = (model: Model, options: XsdOptions): { types: XmlElement[]; rootConstraints: XmlElement[] } => {
  const formats: Record<string, XsdFormat> = { ...DEFAULT_FORMATS, ...normaliseFormats(options.formats ?? {}) }
  const typeName = options.typeName ?? defaultTypeName
  const report: Report = options.onUnsupported ?? (() => {})
  const v11 = options.version === '1.1'
  const prefix = options.namespacePrefix
  const out: XmlElement[] = []
  const defined = new Map<string, string>()
  const refTypes = new Map<string, string>()
  const rootTypeName = options.rootTypeName ?? 'RootType'
  if (typeof model.schema.$ref === 'string') refTypes.set(model.schema.$ref, rootTypeName)

  const claim = (name: string, owner: string): boolean => {
    const previous = defined.get(name)
    if (previous !== undefined && previous !== owner) {
      throw new Error(`Type name "${name}" is produced by both "${previous}" and "${owner}"; pass a typeName option`)
    }
    defined.set(name, owner)
    return previous === undefined
  }

  /** the type of a node and whether it still needs to be defined */
  const nameOf = (node: ModelNode): { name: string; isNew: boolean } => {
    if (node.ref !== undefined) {
      const name = refTypes.get(node.ref) ?? refTypeName(node.ref)
      refTypes.set(node.ref, name)
      return { name, isNew: claim(name, node.ref) }
    }
    const name = typeName(node.path)
    return { name, isNew: claim(name, node.path.join('.')) }
  }

  const elementFor = (node: ModelNode): XmlElement => {
    const declaration = (type: string, extra: XmlElement[] = []) =>
      element(
        'xs:element',
        [
          ['name', node.name],
          ['type', type],
          ['minOccurs', node.minOccurs],
          ['maxOccurs', node.maxOccurs],
          ['nillable', node.nullable ? 'true' : undefined],
        ],
        [...documentation(options, node.title, node.description), ...extra],
      )

    reportKeywords(node, report, v11)
    switch (node.kind) {
      case 'any':
        return declaration('xs:anyType')
      case 'ref': {
        const type = refTypes.get(node.ref)
        if (type === undefined) {
          throw new Error(
            `Recursive $ref "${node.ref}" at "${node.path.join('.')}" needs the referenced schema without sibling keywords`,
          )
        }
        return declaration(type)
      }
      case 'object': {
        if (node.children.length === 0 && node.open) return declaration('xs:anyType')
        const { name, isNew } = nameOf(node)
        if (isNew) complexType(name, node.path, node.children, node.open, node.ref, node.schema)
        return declaration(name, uniqueConstraints(node.children, node.path))
      }
      case 'value': {
        const content = valueContent(node, formats, options, report)
        if (typeof content === 'string') return declaration(content)
        const { name, isNew } = nameOf(node)
        if (isNew) out.push(element('xs:simpleType', [['name', name]], [content]))
        return declaration(name)
      }
    }
  }

  const complexType = (
    name: string,
    path: readonly string[],
    children: readonly ModelNode[],
    open: boolean,
    ref: string | undefined,
    schema: JsonSchema,
  ) => {
    // registered before the children, so that a recursive reference finds it
    if (ref !== undefined) refTypes.set(ref, name)
    // an array that must stay empty (items: false) has no element at all
    const elements = children.filter((child) => child.maxOccurs !== 0).map(elementFor)
    if (!v11) {
      if (open && children.length > 0) {
        report({
          path,
          keyword: 'additionalProperties',
          message: 'other properties are allowed, but the XSD sequence is closed (XSD 1.1: open content)',
        })
      }
      out.push(element('xs:complexType', [['name', name]], [element('xs:sequence', [], elements)]))
      return
    }
    const openContent =
      open || schema.patternProperties !== undefined
        ? [element('xs:openContent', [['mode', 'interleave']], [element('xs:any', [['processContents', 'lax']])])]
        : []
    const asserts = assertions(schema, children, path).map((test) =>
      element('xs:assert', [
        ['test', test],
        ['xpathDefaultNamespace', '##targetNamespace'],
      ]),
    )
    out.push(
      element('xs:complexType', [['name', name]], [...openContent, element('xs:sequence', [], elements), ...asserts]),
    )
  }

  /** XSD 1.1: the parts of an object's schema, and of its children's, that the structure does not express */
  const assertions = (schema: JsonSchema, children: readonly ModelNode[], path: readonly string[]): string[] => {
    // variables are numbered per type, so that the output does not depend on what was generated before
    let count = 0
    const context: AssertionContext = {
      elementName: options.elementName ?? ((key) => key),
      unsupported: (keyword, message) => report({ path, keyword, message }),
      variable: () => `$v${++count}`,
    }
    const self = { kind: 'object', children } as unknown as ModelNode
    const tests = [
      objectTest(
        pick(schema, [
          'patternProperties',
          'propertyNames',
          'minProperties',
          'maxProperties',
          'dependentRequired',
          'dependentSchemas',
          'dependencies',
          ...(typeof schema.additionalProperties === 'object' ||
          (schema.additionalProperties === false && schema.patternProperties !== undefined)
            ? (['additionalProperties'] as const)
            : []),
        ]),
        '.',
        children,
        path,
        context,
      ),
      elementTest(pick(schema, ['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else']), '.', self, path, context),
    ]
    for (const child of children) {
      const childContext = {
        ...context,
        unsupported: (keyword: string, message: string) => report({ path: child.path, keyword, message }),
      }
      if (child.array && child.arraySchema) {
        const array = child.arraySchema
        const simpleUnique =
          child.kind === 'value' ||
          (child.kind === 'object' &&
            child.children.length > 0 &&
            child.children.every((c) => c.kind === 'value' && c.required && !c.array && !c.nullable))
        tests.push(
          arrayTest(
            pick(array, [
              'contains',
              'minContains',
              'maxContains',
              'prefixItems',
              'additionalItems',
              ...(Array.isArray(array.items) || array.prefixItems !== undefined ? (['items'] as const) : []),
              ...(simpleUnique ? [] : (['uniqueItems'] as const)),
            ]),
            child.name,
            child,
            child.path,
            childContext,
          ),
        )
      }
      if (child.kind === 'value') {
        const residual = valueResidual(child)
        if (Object.keys(residual).length > 0) {
          const v = context.variable()
          const test = elementTest(residual, v, child, child.path, childContext)
          if (test !== 'true()') tests.push(`every ${v} in ${child.name} satisfies (${test})`)
        }
      }
    }
    return tests.filter((test) => test !== 'true()')
  }

  /** `uniqueItems` of array children, as identity constraints in the parent's element declaration */
  const uniqueConstraints = (children: readonly ModelNode[], parentPath: readonly string[]): XmlElement[] =>
    children.flatMap((child) => {
      if (!child.array || child.arraySchema?.uniqueItems !== true) return []
      const step = (node: { name: string }) => (prefix === undefined ? node.name : `${prefix}:${node.name}`)
      let fields: string[] | undefined
      if (child.kind === 'value') fields = ['.']
      else if (
        child.kind === 'object' &&
        child.children.length > 0 &&
        child.children.every((c) => c.kind === 'value' && c.required && !c.array && !c.nullable)
      ) {
        fields = child.children.map(step)
      }
      if (fields === undefined) {
        // XSD 1.1 checks it with an assertion
        if (v11) return []
        report({
          path: child.path,
          keyword: 'uniqueItems',
          message: 'only items that are values, or objects of required values, can be unique in XSD 1.0',
        })
        return []
      }
      return [
        element(
          'xs:unique',
          [['name', ['unique', ...parentPath, child.key].join('.')]],
          [
            element('xs:selector', [['xpath', step(child)]]),
            ...fields.map((xpath) => element('xs:field', [['xpath', xpath]])),
          ],
        ),
      ]
    })

  if (typeof model.schema.$ref === 'string') refTypes.set(model.schema.$ref, rootTypeName)
  claim(rootTypeName, '(root)')
  if (!v11) reportObjectKeywords([], model.schema, report)
  complexType(rootTypeName, [], model.children, model.open, undefined, model.schema)
  return { types: out, rootConstraints: uniqueConstraints(model.children, []) }
}

const normaliseFormats = (formats: Readonly<Record<string, string | XsdFormat>>): Record<string, XsdFormat> =>
  Object.fromEntries(
    Object.entries(formats).map(([format, value]) => [
      format,
      typeof value === 'string'
        ? { type: value, base: value.startsWith('xs:') ? (value as BuiltinType) : 'xs:string' }
        : value,
    ]),
  )

const documentation = (options: XsdOptions, title?: string, description?: string): XmlElement[] => {
  if (!options.documentation) return []
  const texts = [title, description].filter((text): text is string => text !== undefined && text !== '')
  return texts.length === 0
    ? []
    : [
        element(
          'xs:annotation',
          [],
          texts.map((text) => element('xs:documentation', [], [text])),
        ),
      ]
}

// ---------------------------------------------------------------- values

const BUILTIN: Readonly<Record<ValueType, BuiltinType>> = {
  string: 'xs:string',
  number: 'xs:decimal',
  integer: 'xs:integer',
  boolean: 'xs:boolean',
}
const STRING_LIKE: readonly string[] = ['xs:string', 'xs:anyURI']
const NUMERIC: readonly string[] = ['xs:decimal', 'xs:integer', 'xs:int', 'xs:long']
const INTEGER: readonly string[] = ['xs:integer', 'xs:int', 'xs:long']

interface Member {
  /** the base type */
  readonly type: string
  /** a format restriction the facets build on (its pattern and the schema's must both hold) */
  readonly inner?: XmlElement
  readonly facets: XmlElement[]
}

const restriction = ({ type, inner, facets }: Member): XmlElement =>
  inner === undefined
    ? element('xs:restriction', [['base', type]], facets)
    : element('xs:restriction', [], [element('xs:simpleType', [], [inner]), ...facets])

const isPlain = (m: Member): boolean => m.facets.length === 0 && m.inner === undefined

/**
 * The content of a value: a type name when the value is unrestricted, otherwise the `xs:restriction` or
 * `xs:union` of a simple type. A JSON Schema keyword applies only to its own type, so each member of a union
 * gets only its own restrictions.
 */
const valueContent = (
  node: ValueNode,
  formats: Readonly<Record<string, XsdFormat>>,
  options: XsdOptions,
  report: Report,
): string | XmlElement => {
  const members = node.types
    .map((type) => member(node, type, formats, options, report))
    .filter((m): m is Member => m !== undefined)
  const [first] = members
  if (first === undefined) {
    // choices of none of the types: nothing is allowed
    return element('xs:restriction', [['base', 'xs:string']], [element('xs:pattern', [['value', '[^\\s\\S]']])])
  }
  if (members.length === 1) return isPlain(first) ? first.type : restriction(first)
  return element(
    'xs:union',
    [],
    members.map((m) =>
      element('xs:simpleType', [], [isPlain(m) ? element('xs:restriction', [['base', m.type]]) : restriction(m)]),
    ),
  )
}

const facet = (name: string, value: string | number | boolean, children: XmlElement[] = []): XmlElement =>
  element(`xs:${name}`, [['value', value]], children)

const member = (
  node: ValueNode,
  type: ValueType,
  formats: Readonly<Record<string, XsdFormat>>,
  options: XsdOptions,
  report: Report,
): Member | undefined => {
  const format = node.format === undefined ? undefined : formats[node.format]
  // a format applies to the type it is made for: string formats to strings, number formats to numbers
  const formatIsNumeric = format?.base !== undefined && NUMERIC.includes(format.base)
  const own = format !== undefined && (type === 'string' ? !formatIsNumeric : formatIsNumeric) ? format : undefined
  const base = own ? own.base : BUILTIN[type]
  const typeName = own?.type ?? BUILTIN[type]
  // a complex type cannot be restricted
  if (base === undefined) return { type: typeName, facets: [] }

  const choices = node.choices.filter((choice) => fitsType(choice.value, type))
  if (node.choices.length > 0 && choices.length === 0) return undefined
  const c = node.constraints

  const formatFacets: XmlElement[] = [
    ...(own?.pattern !== undefined ? [facet('pattern', own.pattern)] : []),
    ...(own?.minLength !== undefined ? [facet('minLength', own.minLength)] : []),
    ...(own?.maxLength !== undefined ? [facet('maxLength', own.maxLength)] : []),
  ]

  const facets: XmlElement[] = []
  if (base === 'xs:boolean') {
    // xs:boolean allows no xs:enumeration, only xs:pattern: match the lexical forms of the allowed values
    if (choices.length > 0) {
      facets.push(
        facet('pattern', choices.map(({ value }) => (String(value) === 'true' ? 'true|1' : 'false|0')).join('|')),
      )
    }
  } else {
    for (const choice of choices) facets.push(facet('enumeration', choice.value, choiceDocumentation(options, choice)))
    if (type === 'string' && c.pattern !== undefined) facets.push(facet('pattern', patternOf(c.pattern, node.path)))
    if (type === 'string' && STRING_LIKE.includes(base)) {
      if (c.minLength !== undefined) facets.push(facet('minLength', c.minLength))
      if (c.maxLength !== undefined) facets.push(facet('maxLength', c.maxLength))
    }
    if (type !== 'string' && NUMERIC.includes(base)) {
      if (c.exclusiveMinimum !== undefined) facets.push(facet('minExclusive', c.exclusiveMinimum))
      else if (c.minimum !== undefined) facets.push(facet('minInclusive', c.minimum))
      if (c.exclusiveMaximum !== undefined) facets.push(facet('maxExclusive', c.exclusiveMaximum))
      else if (c.maximum !== undefined) facets.push(facet('maxInclusive', c.maximum))
      if (c.multipleOf !== undefined) {
        const digits = decimalPlaces(c.multipleOf)
        const pattern = multiplePattern(c.multipleOf, INTEGER.includes(base))
        if (digits !== undefined) {
          // every integer is a multiple of 0.1, 0.01, …
          if (!INTEGER.includes(base)) facets.push(facet('fractionDigits', digits))
        } else if (pattern !== undefined) facets.push(facet('pattern', pattern))
        else if (options.version !== '1.1') {
          report({
            path: node.path,
            keyword: 'multipleOf',
            message: `multipleOf ${c.multipleOf} has no XSD 1.0 facet (XSD 1.1: assertion)`,
          })
        }
      }
    }
  }

  // the format's facets and the schema's must both hold: two patterns in one restriction would be alternatives
  if (formatFacets.length > 0 && facets.length > 0) {
    return { type: typeName, inner: element('xs:restriction', [['base', typeName]], formatFacets), facets }
  }
  return { type: typeName, facets: [...formatFacets, ...facets] }
}

const choiceDocumentation = (options: XsdOptions, choice: Choice): XmlElement[] => documentation(options, choice.title)

const patternOf = (pattern: string, path: readonly string[]): string => {
  try {
    return xsdPattern(pattern)
  } catch (error) {
    if (error instanceof PatternError) {
      throw new PatternError(
        error.pattern,
        `${error.message.replace(/^pattern "[^"]*": /, '')} (property "${path.join('.')}")`,
      )
    }
    throw error
  }
}

const fitsType = (value: string | number | boolean, type: ValueType): boolean =>
  type === 'string'
    ? typeof value === 'string'
    : type === 'boolean'
      ? typeof value === 'boolean'
      : type === 'integer'
        ? typeof value === 'number' && Number.isInteger(value)
        : typeof value === 'number'

/** multipleOf 0.1, 0.01, ... is a number of decimal places. */
const decimalPlaces = (multipleOf: number): number | undefined => {
  if (!(multipleOf > 0 && multipleOf < 1)) return undefined
  const digits = Math.round(-Math.log10(multipleOf))
  return Math.abs(10 ** -digits - multipleOf) < 1e-12 ? digits : undefined
}

/**
 * multipleOf 2, 5, 10, 20, 50, 100, … as a pattern on the digits: the last digits decide. A decimal must then
 * have no fraction other than zeros. Other steps have no XSD 1.0 form.
 */
const multiplePattern = (multipleOf: number, integer: boolean): string | undefined => {
  if (!Number.isInteger(multipleOf) || multipleOf < 2) return undefined
  const zeros = String(multipleOf).match(/0*$/)?.[0].length ?? 0
  const lead = multipleOf / 10 ** zeros
  const digit = lead === 1 ? '' : lead === 2 ? '[02468]' : lead === 5 ? '[05]' : undefined
  if (digit === undefined) return undefined
  return `[+\\-]?([0-9]*${digit}${'0'.repeat(zeros)}|0+)${integer ? '' : '(\\.0*)?'}`
}

// ---------------------------------------------------------------- what XSD 1.0 cannot express

const reportKeywords = (node: ModelNode, report: Report, v11: boolean) => {
  const schema = node.schema
  if (node.array && node.arraySchema) {
    const array = node.arraySchema
    if ((!v11 && array.prefixItems !== undefined) || Array.isArray(array.items)) {
      report({
        path: node.path,
        keyword: 'prefixItems',
        message: 'items by position (a tuple) have no XSD form; any items are allowed',
      })
    }
    if (!node.required && (array.minItems ?? 0) > 0) {
      report({
        path: node.path,
        keyword: 'minItems',
        message:
          'an optional array: in XML an empty array and a missing one are both no element, so an empty one is accepted',
      })
    }
    for (const keyword of ['contains', 'minContains', 'maxContains'] as const) {
      if (!v11 && array[keyword] !== undefined)
        report({ path: node.path, keyword, message: `${keyword} needs XSD 1.1 assertions` })
    }
  }
  if (!v11 && node.kind === 'object') reportObjectKeywords(node.path, schema, report)
  if (node.kind === 'value' && (schema.enum ?? []).some((value) => value !== null && typeof value === 'object')) {
    report({ path: node.path, keyword: 'enum', message: 'object or array values in enum have no XSD 1.0 form' })
  }
  if (node.kind === 'value' && schema.format === 'regex') {
    report({ path: node.path, keyword: 'format', message: 'format regex cannot be checked by XSD' })
  }
  if (!v11 && node.kind !== 'object' && schema.not !== undefined) {
    report({ path: node.path, keyword: 'not', message: 'not needs XSD 1.1 assertions' })
  }
}

const reportObjectKeywords = (path: readonly string[], schema: JsonSchema, report: Report) => {
  const conditional = (keyword: string, sub: JsonSchemaOrBoolean | undefined) => {
    if (typeof sub !== 'object') return
    const restricts =
      (sub.required?.length ?? 0) > 0 ||
      Object.keys(sub).some((k) => !['properties', 'title', 'description', 'required'].includes(k))
    if (restricts) {
      report({
        path,
        keyword,
        message: `requirements in ${keyword} make elements optional in XSD 1.0 (XSD 1.1: assertion)`,
      })
    }
  }
  if (schema.if !== undefined) {
    conditional('then', schema.then)
    conditional('else', schema.else)
  }
  for (const keyword of ['oneOf', 'anyOf'] as const) {
    if (
      schema[keyword]?.some(
        (sub) => typeof sub === 'object' && (sub.properties !== undefined || sub.required !== undefined),
      )
    ) {
      report({
        path,
        keyword,
        message: `alternatives in ${keyword} are merged into one sequence, all optional (XSD 1.1: assertion)`,
      })
    }
  }
  for (const keyword of [
    'not',
    'dependentRequired',
    'dependentSchemas',
    'dependencies',
    'minProperties',
    'maxProperties',
    'patternProperties',
    'propertyNames',
  ] as const) {
    if (schema[keyword] !== undefined) report({ path, keyword, message: `${keyword} needs XSD 1.1 assertions` })
  }
  if (typeof schema.additionalProperties === 'object') {
    report({ path, keyword: 'additionalProperties', message: 'a schema for other properties has no XSD form' })
  }
}

/** A schema with only the given keywords (those present). */
const pick = <K extends keyof JsonSchema>(schema: JsonSchema, keys: readonly K[]): JsonSchema => {
  const picked: JsonSchema = {}
  for (const key of keys)
    if (schema[key] !== undefined) (picked as Record<string, unknown>)[key as string] = schema[key]
  return picked
}

/** Keywords of a value the facets do not express. */
const valueResidual = (node: ValueNode): JsonSchema => {
  const schema = node.schema
  const multipleOf = node.constraints.multipleOf
  const constsOnly = schema.oneOf?.every((option) => typeof option === 'object' && option.const !== undefined) ?? true
  return {
    ...pick(schema, ['not', 'allOf', 'anyOf', 'if', 'then', 'else']),
    ...(!constsOnly && schema.oneOf !== undefined && { oneOf: schema.oneOf }),
    ...(multipleOf !== undefined &&
      decimalPlaces(multipleOf) === undefined &&
      multiplePattern(multipleOf, true) === undefined && { multipleOf }),
  }
}
