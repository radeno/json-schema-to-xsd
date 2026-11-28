import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { describe, expect, test } from 'vitest'
import { type JsonSchema, toModel, toXsd, type UnsupportedKeyword } from '../src/index.ts'
import { toXml } from './support/instance.ts'
import { xerces } from './support/xerces.ts'

// XSD 1.1 mode: what 1.0 reports as unsupported is checked by assertions and open content. Validated with
// Xerces-J (XERCES_HOME); skipped without it.
const ajv = new Ajv2020({ strict: false, allErrors: true })
addFormats.default(ajv)

const expectSameVerdicts = async (schema: JsonSchema, documents: readonly unknown[]) => {
  const model = toModel(schema)
  const issues: UnsupportedKeyword[] = []
  const xsd = toXsd(model, {
    rootElement: 'root',
    targetNamespace: 'urn:test',
    version: '1.1',
    onUnsupported: (issue) => issues.push(issue),
  })
  expect(issues).toEqual([])
  const results = await (xerces as NonNullable<typeof xerces>)(
    xsd,
    documents.map((document) => toXml(model, document, { others: true })),
  )
  const validate = ajv.compile(schema)
  const mismatches = documents.flatMap((document, i) => {
    const json = validate(document) === true
    const xml = results[i]?.valid === true
    return json === xml ? [] : [{ document: JSON.stringify(document), ajv: json, xsd: xml, errors: results[i]?.errors }]
  })
  expect(mismatches).toEqual([])
}

const closed = { type: 'object', additionalProperties: false } as const

describe.skipIf(xerces === undefined)('XSD 1.1 and ajv agree', () => {
  test('if / then / else with requirements', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        required: ['kind'],
        properties: { kind: { enum: ['person', 'company'] }, name: { type: 'string' }, id: { type: 'string' } },
        if: { properties: { kind: { const: 'person' } } },
        then: { required: ['name'] },
        else: { required: ['id'], properties: { id: { pattern: '^[0-9]{8}$' } } },
      },
      [
        { kind: 'person', name: 'Ann' },
        { kind: 'person' },
        { kind: 'company', id: '12345678' },
        { kind: 'company', id: '1234' },
        { kind: 'company', name: 'X' },
      ],
    )
  })

  test('dependentRequired and dependentSchemas', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        properties: { card: { type: 'string' }, cvc: { type: 'string' }, limit: { type: 'integer' } },
        dependentRequired: { card: ['cvc'] },
        dependentSchemas: { limit: { properties: { limit: { maximum: 100 } }, required: ['card'] } },
      },
      [
        {},
        { card: '1', cvc: '2' },
        { card: '1' },
        { card: '1', cvc: '2', limit: 50 },
        { limit: 50 },
        { card: '1', cvc: '2', limit: 500 },
      ],
    )
  })

  test('alternatives of objects: oneOf and anyOf', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        properties: {
          contact: {
            ...closed,
            properties: { email: { type: 'string' }, phone: { type: 'string' } },
            oneOf: [{ required: ['email'] }, { required: ['phone'] }],
          },
          address: {
            ...closed,
            properties: { street: { type: 'string' }, box: { type: 'string' } },
            anyOf: [{ required: ['street'] }, { required: ['box'] }],
          },
        },
      },
      [
        { contact: { email: 'a' } },
        { contact: { phone: '1' } },
        { contact: { email: 'a', phone: '1' } },
        { contact: {} },
        { address: { street: 's' } },
        { address: { street: 's', box: 'b' } },
        { address: {} },
      ],
    )
  })

  test('values: not, anyOf, oneOf of types, any multipleOf', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        properties: {
          code: { type: 'string', not: { enum: ['admin', 'root'] } },
          size: { type: 'string', anyOf: [{ maxLength: 2 }, { pattern: '^x' }] },
          one: { type: 'string', oneOf: [{ minLength: 3 }, { pattern: '^a' }] },
          three: { type: 'integer', multipleOf: 3 },
          step: { type: 'number', multipleOf: 0.3 },
        },
      },
      [
        { code: 'user' },
        { code: 'root' },
        { size: 'ab' },
        { size: 'xlong' },
        { size: 'long' },
        { one: 'abc' },
        { one: 'bcd' },
        { one: 'ab' },
        { one: 'b' },
        { three: 9 },
        { three: 10 },
        { three: -3 },
        { step: 0.9 },
        { step: 1 },
      ],
    )
  })

  test('property counts', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        properties: { a: { type: 'string' }, b: { type: 'string' }, c: { type: 'string' } },
        minProperties: 1,
        maxProperties: 2,
      },
      [{}, { a: '1' }, { a: '1', b: '2' }, { a: '1', b: '2', c: '3' }],
    )
  })

  test('open content: other properties, with a schema, by pattern, by name', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        properties: {
          open: { type: 'object', properties: { a: { type: 'string' } } },
          typed: { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: { type: 'integer' } },
          patterned: {
            ...closed,
            properties: { a: { type: 'string' } },
            patternProperties: { '^x_': { type: 'integer' } },
          },
          named: { type: 'object', properties: { a: { type: 'string' } }, propertyNames: { maxLength: 3 } },
        },
      },
      [
        { open: { a: 's', b: 'anything' } },
        { typed: { a: 's', b: 5 } },
        { typed: { a: 's', b: 'five' } },
        { patterned: { a: 's', x_n: 1 } },
        { patterned: { a: 's', x_n: 'one' } },
        { patterned: { a: 's', y: 1 } },
        { named: { a: 's', abc: 1 } },
        { named: { a: 's', abcd: 1 } },
      ],
    )
  })

  test('arrays: contains, tuples, unique objects', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        required: ['list'],
        properties: {
          list: {
            type: 'array',
            items: { type: 'integer' },
            contains: { minimum: 10 },
            maxContains: 2,
          },
          pair: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], items: false },
          people: {
            type: 'array',
            uniqueItems: true,
            items: { ...closed, properties: { name: { type: 'string' }, age: { type: 'integer' } } },
          },
        },
      },
      [
        { list: [1, 10] },
        { list: [1, 2] },
        { list: [10, 11, 12] },
        { list: [10], pair: ['a', 1] },
        { list: [10], pair: ['a', 'b'] },
        { list: [10], pair: ['a', 1, 2] },
        { list: [10], people: [{ name: 'a' }, { name: 'b' }] },
        {
          list: [10],
          people: [
            { name: 'a', age: 1 },
            { name: 'a', age: 1 },
          ],
        },
        { list: [10], people: [{ name: 'a' }, { name: 'a', age: 1 }] },
      ],
    )
  })
})
