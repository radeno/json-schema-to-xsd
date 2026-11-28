import { describe, expect, test } from 'vitest'
import { type JsonSchema, jsonSchemaToXsd, toModel, toXsdTypes, type XsdOptions } from '../src/index.ts'

const types = (properties: Record<string, JsonSchema>, options: XsdOptions = {}, required: string[] = []): string =>
  toXsdTypes(toModel({ type: 'object', additionalProperties: false, properties, required }), options)

describe('elements', () => {
  test('a sequence in property order with occurrence and nillable', () => {
    expect(
      types(
        { a: { type: 'string' }, b: { type: ['integer', 'null'] }, c: { type: 'array', items: { type: 'boolean' } } },
        {},
        ['a'],
      ),
    ).toBe(
      '<xs:complexType name="RootType"><xs:sequence>' +
        '<xs:element name="a" type="xs:string" minOccurs="1" maxOccurs="1"/>' +
        '<xs:element name="b" type="xs:integer" minOccurs="0" maxOccurs="1" nillable="true"/>' +
        '<xs:element name="c" type="xs:boolean" minOccurs="0" maxOccurs="unbounded"/>' +
        '</xs:sequence></xs:complexType>',
    )
  })

  test('number is xs:decimal: a JSON number allows decimals', () => {
    expect(types({ rate: { type: 'number' } })).toContain('type="xs:decimal"')
  })

  test('nested objects get a type named after their path, defined before their parent', () => {
    expect(
      types({
        person: {
          type: 'object',
          additionalProperties: false,
          properties: { address: { type: 'object', additionalProperties: false, properties: {} } },
        },
      }),
    ).toMatch(
      /^<xs:complexType name="PersonAddressType">.*<xs:complexType name="PersonType">.*<xs:complexType name="RootType">/,
    )
  })

  test('two paths with the same type name are refused instead of silently sharing a type', () => {
    expect(() =>
      types({
        aB: {
          type: 'object',
          additionalProperties: false,
          properties: { c: { type: 'object', additionalProperties: false, properties: {} } },
        },
        a: {
          type: 'object',
          additionalProperties: false,
          properties: { bC: { type: 'object', additionalProperties: false, properties: {} } },
        },
      }),
    ).toThrow(/produced by both/)
  })
})

describe('formats', () => {
  test('formats follow ajv-formats: a time zone for time and date-time, a scheme for uri', () => {
    const xsd = types({
      d: { type: 'string', format: 'date' },
      t: { type: 'string', format: 'time' },
      dt: { type: 'string', format: 'date-time' },
      u: { type: 'string', format: 'uri' },
      unknown: { type: 'string', format: 'my-format' },
    })
    expect(xsd).toContain(
      '<xs:simpleType name="DType"><xs:restriction base="xs:date"><xs:pattern value="[0-9]{4}-[0-9]{2}-[0-9]{2}"/>',
    )
    expect(xsd).toContain('<xs:restriction base="xs:time"><xs:pattern value=".*(Z|[+\\-][0-9]{2}:[0-9]{2})"/>')
    expect(xsd).toContain('<xs:restriction base="xs:dateTime">')
    expect(xsd).toContain('<xs:restriction base="xs:anyURI"><xs:pattern value="[a-zA-Z][a-zA-Z0-9+\\-.]*:.*"/>')
    // an unknown format is an annotation only
    expect(xsd).toContain('name="unknown" type="xs:string"')
  })

  test('a format can be replaced by a plain built-in type', () => {
    expect(types({ t: { type: 'string', format: 'time' } }, { formats: { time: 'xs:time' } })).toContain(
      'name="t" type="xs:time"',
    )
  })

  test("a format's pattern and the schema's pattern must both hold: nested restrictions", () => {
    expect(types({ v: { type: 'string', format: 'uuid', pattern: '^0' } })).toContain(
      '<xs:simpleType name="VType"><xs:restriction><xs:simpleType><xs:restriction base="xs:string"><xs:pattern value="([uU]',
    )
  })

  test('a number format restricts numbers', () => {
    expect(types({ n: { type: 'integer', format: 'int32' } })).toContain('name="n" type="xs:int"')
  })

  test('custom simple and complex types', () => {
    const options: XsdOptions = { formats: { email: 'EmailType', file: { type: 'FileType' } } }
    expect(types({ e: { type: 'string', format: 'email', maxLength: 9 } }, options)).toContain(
      '<xs:restriction base="EmailType"><xs:maxLength value="9"/></xs:restriction>',
    )
    // a complex type cannot be restricted
    expect(types({ f: { type: 'string', format: 'file', maxLength: 9 } }, options)).toContain(
      'name="f" type="FileType"',
    )
  })
})

describe('facets', () => {
  const restriction = (schema: JsonSchema): string =>
    types({ v: schema }).match(/<xs:restriction[^>]*>.*?<\/xs:restriction>/)?.[0] ?? ''

  test('const, enum and oneOf become enumerations', () => {
    expect(restriction({ const: 'Ružomberok' })).toBe(
      '<xs:restriction base="xs:string"><xs:enumeration value="Ružomberok"/></xs:restriction>',
    )
    expect(restriction({ type: 'number', enum: [1.5, 1.2] })).toContain(
      '<xs:enumeration value="1.5"/><xs:enumeration value="1.2"/>',
    )
  })

  test('xs:boolean allows only a pattern: true is "true|1"', () => {
    expect(restriction({ type: 'boolean', const: true })).toBe(
      '<xs:restriction base="xs:boolean"><xs:pattern value="true|1"/></xs:restriction>',
    )
  })

  test('length, range and decimal places', () => {
    expect(restriction({ type: 'string', minLength: 5, maxLength: 5 })).toContain(
      '<xs:minLength value="5"/><xs:maxLength value="5"/>',
    )
    expect(restriction({ type: 'integer', minimum: 0, maximum: 365 })).toContain(
      '<xs:minInclusive value="0"/><xs:maxInclusive value="365"/>',
    )
    expect(restriction({ type: 'number', exclusiveMinimum: 0, multipleOf: 0.01 })).toContain(
      '<xs:minExclusive value="0"/><xs:fractionDigits value="2"/>',
    )
    // a step of 5 is a pattern on the last digit; a step of 3 has no XSD 1.0 form
    expect(restriction({ type: 'integer', multipleOf: 5 })).toBe(
      '<xs:restriction base="xs:integer"><xs:pattern value="[+\\-]?([0-9]*[05]|0+)"/></xs:restriction>',
    )
    const issues: string[] = []
    types({ v: { type: 'integer', multipleOf: 3 } }, { onUnsupported: (issue) => issues.push(issue.keyword) })
    expect(issues).toEqual(['multipleOf'])
  })

  test('facets only where XSD allows them', () => {
    const plainDate = { formats: { date: 'xs:date' } }
    expect(types({ v: { type: 'string', format: 'date', maxLength: 10 } }, plainDate)).toContain(
      'name="v" type="xs:date"',
    )
    expect(types({ v: { type: 'string', format: 'date', pattern: '^20.*$' } }, plainDate)).toContain(
      '<xs:restriction base="xs:date"><xs:pattern value="20.*"/></xs:restriction>',
    )
  })

  test('restrictions of array items apply to every item', () => {
    expect(types({ v: { type: 'array', items: { type: 'string', enum: ['sk', 'cz'] } } })).toContain(
      'name="v" type="VType" minOccurs="0" maxOccurs="unbounded"',
    )
  })

  test('values are escaped', () => {
    expect(restriction({ enum: ['a&b', 'c"d', 'e<f'] })).toContain(
      '<xs:enumeration value="a&amp;b"/><xs:enumeration value="c&quot;d"/><xs:enumeration value="e&lt;f"/>',
    )
  })
})

test('a whole document with a target namespace', () => {
  expect(
    jsonSchemaToXsd(
      { type: 'object', properties: { a: { type: 'string' } } },
      { rootElement: 'doc', targetNamespace: 'urn:x' },
    ),
  ).toBe(
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:x" xmlns="urn:x" xmlns:tns="urn:x" elementFormDefault="qualified">',
      '  <xs:element name="doc" type="RootType"/>',
      '  <xs:complexType name="RootType">',
      '    <xs:sequence>',
      '      <xs:element name="a" type="xs:string" minOccurs="0" maxOccurs="1"/>',
      '    </xs:sequence>',
      '  </xs:complexType>',
      '</xs:schema>',
      '',
    ].join('\n'),
  )
})
