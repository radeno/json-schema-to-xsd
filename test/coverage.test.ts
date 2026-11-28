import { describe, expect, test } from 'vitest'
import {
  type JsonSchema,
  jsonSchemaToXsd,
  toModel,
  toXsdParts,
  toXsdTypes,
  type UnsupportedKeyword,
} from '../src/index.ts'

const closed = { type: 'object', additionalProperties: false } as const

const issues = (schema: JsonSchema, version: '1.0' | '1.1' = '1.0'): string[] => {
  const found: UnsupportedKeyword[] = []
  toXsdTypes(toModel(schema), { version, onUnsupported: (issue) => found.push(issue) })
  return found.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.keyword}`)
}

const CASES = [
  [
    {
      ...closed,
      properties: { a: { type: 'string' } },
      if: { properties: { a: { const: 'x' } } },
      then: { required: ['a'] },
    },
    ['(root): then'],
  ],
  [
    { ...closed, properties: { a: { type: 'string' }, b: { type: 'string' } }, dependentRequired: { a: ['b'] } },
    ['(root): dependentRequired'],
  ],
  [{ ...closed, properties: {}, minProperties: 1 }, ['(root): minProperties']],
  [{ type: 'object', properties: { a: { type: 'string' } } }, ['(root): additionalProperties']],
  [{ ...closed, properties: { list: { type: 'array', prefixItems: [{ type: 'string' }] } } }, ['list: prefixItems']],
  [
    { ...closed, properties: { list: { type: 'array', items: { type: 'string' }, contains: { const: 'a' } } } },
    ['list: contains'],
  ],
  [{ ...closed, properties: { list: { type: 'array', items: { type: 'string' }, minItems: 1 } } }, ['list: minItems']],
  [{ ...closed, properties: { n: { type: 'integer', multipleOf: 3 } } }, ['n: multipleOf']],
  [{ ...closed, properties: { n: { type: 'string', not: { const: 'x' } } } }, ['n: not']],
  [
    {
      ...closed,
      properties: {
        list: { type: 'array', uniqueItems: true, items: { ...closed, properties: { a: { type: 'string' } } } },
      },
    },
    ['list: uniqueItems'],
  ],
] as [JsonSchema, string[]][]

describe('what XSD 1.0 cannot express is reported, not dropped silently', () => {
  test.each(CASES)('%j', (schema, expected) => {
    expect(issues(schema)).toEqual(expected)
  })

  test('a closed object without conditions has nothing to report', () => {
    expect(issues({ ...closed, required: ['a'], properties: { a: { type: 'string', minLength: 1 } } })).toEqual([])
  })
})

describe('XSD 1.1 checks it, except what XML cannot tell apart', () => {
  test.each(CASES)('%j', (schema, expected) => {
    expect(issues(schema, '1.1')).toEqual(expected.filter((issue) => issue === 'list: minItems'))
  })

  test('assertions and open content', () => {
    const xsd = toXsdTypes(
      toModel({
        type: 'object',
        properties: { a: { type: 'string' }, b: { type: 'string' } },
        dependentRequired: { a: ['b'] },
      }),
      { version: '1.1' },
    )
    expect(xsd).toBe(
      '<xs:complexType name="RootType"><xs:openContent mode="interleave"><xs:any processContents="lax"/></xs:openContent>' +
        '<xs:sequence><xs:element name="a" type="xs:string" minOccurs="0" maxOccurs="1"/>' +
        '<xs:element name="b" type="xs:string" minOccurs="0" maxOccurs="1"/></xs:sequence>' +
        '<xs:assert test="(empty(a)) or (exists(b))" xpathDefaultNamespace="##targetNamespace"/></xs:complexType>',
    )
  })
})

describe('XSD 1.0 constructs', () => {
  test('several types become a union, each member with its own restrictions', () => {
    expect(
      toXsdTypes(toModel({ ...closed, properties: { v: { type: ['string', 'integer'], minLength: 2, maximum: 5 } } })),
    ).toContain(
      '<xs:simpleType name="VType"><xs:union>' +
        '<xs:simpleType><xs:restriction base="xs:string"><xs:minLength value="2"/></xs:restriction></xs:simpleType>' +
        '<xs:simpleType><xs:restriction base="xs:integer"><xs:maxInclusive value="5"/></xs:restriction></xs:simpleType>' +
        '</xs:union></xs:simpleType>',
    )
  })

  test('uniqueItems is an xs:unique in the parent element, with the namespace prefix', () => {
    const xsd = jsonSchemaToXsd(
      {
        ...closed,
        properties: {
          order: { ...closed, properties: { tags: { type: 'array', uniqueItems: true, items: { type: 'string' } } } },
        },
      },
      { targetNamespace: 'urn:x', indent: '' },
    )
    expect(xsd).toContain(
      '<xs:element name="order" type="OrderType" minOccurs="0" maxOccurs="1"><xs:unique name="unique.order.tags"><xs:selector xpath="tns:tags"/><xs:field xpath="."/></xs:unique></xs:element>',
    )
  })

  test('identity constraints of root arrays are returned for the root element when embedding', () => {
    const { rootConstraints } = toXsdParts(
      toModel({ ...closed, properties: { tags: { type: 'array', uniqueItems: true, items: { type: 'string' } } } }),
    )
    expect(rootConstraints).toBe(
      '<xs:unique name="unique.tags"><xs:selector xpath="tags"/><xs:field xpath="."/></xs:unique>',
    )
  })

  test('a shared $ref becomes one named type; a recursive one refers to it', () => {
    const xsd = toXsdTypes(
      toModel({
        $defs: {
          'postal-address': { ...closed, properties: { city: { type: 'string' } } },
          node: { ...closed, properties: { next: { $ref: '#/$defs/node' } } },
        },
        ...closed,
        properties: {
          home: { $ref: '#/$defs/postal-address' },
          work: { $ref: '#/$defs/postal-address', title: 'Work' },
          list: { $ref: '#/$defs/node' },
        },
      }),
    )
    expect(xsd.match(/<xs:complexType name="PostalAddressType">/g)).toHaveLength(1)
    expect(xsd).toContain('<xs:element name="home" type="PostalAddressType"')
    expect(xsd).toContain('<xs:element name="work" type="PostalAddressType"')
    expect(xsd).toContain('<xs:complexType name="NodeType"><xs:sequence><xs:element name="next" type="NodeType"')
  })

  test('true is any content, false no element, an open object without properties any content', () => {
    const xsd = toXsdTypes(toModel({ ...closed, properties: { a: true, b: false, c: { type: 'object' } } }))
    expect(xsd).toContain('<xs:element name="a" type="xs:anyType"')
    expect(xsd).not.toContain('name="b"')
    expect(xsd).toContain('<xs:element name="c" type="xs:anyType"')
  })

  test('an array of arrays wraps the inner items', () => {
    expect(
      toXsdTypes(
        toModel({
          ...closed,
          properties: { matrix: { type: 'array', items: { type: 'array', items: { type: 'integer' } } } },
        }),
      ),
    ).toContain(
      '<xs:complexType name="MatrixType"><xs:sequence><xs:element name="item" type="xs:integer" minOccurs="0" maxOccurs="unbounded"/></xs:sequence></xs:complexType>',
    )
  })

  test('documentation: titles, descriptions and choice titles', () => {
    const xsd = jsonSchemaToXsd(
      {
        ...closed,
        title: 'Form',
        properties: {
          role: { type: 'string', title: 'Role', oneOf: [{ const: 'owner', title: 'Owner of the dog' }] },
        },
      },
      { documentation: true, indent: '' },
    )
    expect(xsd).toContain(
      '<xs:element name="root" type="RootType"><xs:annotation><xs:documentation>Form</xs:documentation>',
    )
    expect(xsd).toContain(
      '<xs:enumeration value="owner"><xs:annotation><xs:documentation>Owner of the dog</xs:documentation></xs:annotation></xs:enumeration>',
    )
    expect(xsd).toContain(
      '<xs:element name="role" type="RoleType" minOccurs="0" maxOccurs="1"><xs:annotation><xs:documentation>Role</xs:documentation>',
    )
  })
})
