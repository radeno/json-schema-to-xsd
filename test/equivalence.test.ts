import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { describe, expect, test } from 'vitest'
import { type JsonSchema, toModel, toXsd } from '../src/index.ts'
import { toXml } from './support/instance.ts'
import { xerces } from './support/xerces.ts'
import { validateAll } from './support/xmllint.ts'

// The promise of the package: for the same document, the generated XSD and a JSON Schema validator (ajv, with
// ajv-formats) agree on valid or not. Each case lists documents on both sides of every restriction. With
// XERCES_HOME set, the XSD 1.1 output is checked as well: the same verdicts with Xerces.
const ajv = new Ajv2020({ strict: false, allErrors: true })
addFormats.default(ajv)

const expectSameVerdicts = async (schema: JsonSchema, documents: readonly unknown[]) => {
  const model = toModel(schema)
  const xsd = toXsd(model, { rootElement: 'root', targetNamespace: 'urn:test' })
  const results = await validateAll(
    xsd,
    documents.map((document) => toXml(model, document)),
  )
  const validate = ajv.compile(schema)
  const mismatches = documents.flatMap((document, i) => {
    const json = validate(document) === true
    const xml = results[i]?.valid === true
    return json === xml ? [] : [{ document: JSON.stringify(document), ajv: json, xsd: xml, errors: results[i]?.errors }]
  })
  expect(mismatches).toEqual([])
  if (xerces === undefined) return
  const xsd11 = toXsd(model, { rootElement: 'root', targetNamespace: 'urn:test', version: '1.1' })
  const results11 = await xerces(
    xsd11,
    documents.map((document) => toXml(model, document, { others: true })),
  )
  const mismatches11 = documents.flatMap((document, i) => {
    const json = validate(document) === true
    const xml = results11[i]?.valid === true
    return json === xml
      ? []
      : [{ document: JSON.stringify(document), ajv: json, xsd11: xml, errors: results11[i]?.errors }]
  })
  expect(mismatches11).toEqual([])
}

const closed = { type: 'object', additionalProperties: false } as const

describe('XSD and ajv agree', () => {
  test('values: length, pattern, range, decimal places, steps, const and enum', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        required: ['name', 'count'],
        properties: {
          name: { type: 'string', minLength: 2, maxLength: 5, pattern: '^[A-Z]' },
          count: { type: 'integer', minimum: 0, maximum: 10 },
          price: { type: 'number', exclusiveMinimum: 0, multipleOf: 0.01 },
          step: { type: 'integer', multipleOf: 5 },
          tens: { type: 'integer', multipleOf: 20 },
          flag: { type: 'boolean', const: true },
          color: { type: 'string', enum: ['red', 'green'] },
          town: { const: 'Ružomberok' },
        },
      },
      [
        { name: 'Ann', count: 3 },
        { name: 'A', count: 3 },
        { name: 'Annabel', count: 3 },
        { name: 'ann', count: 3 },
        { name: 'Ann', count: 11 },
        { name: 'Ann', count: -1 },
        { name: 'Ann' },
        { name: 'Ann', count: 3, price: 0 },
        { name: 'Ann', count: 3, price: 12.5 },
        { name: 'Ann', count: 3, price: 1.234 },
        { name: 'Ann', count: 3, step: 15 },
        { name: 'Ann', count: 3, step: 7 },
        { name: 'Ann', count: 3, step: -10 },
        { name: 'Ann', count: 3, tens: 140 },
        { name: 'Ann', count: 3, tens: 150 },
        { name: 'Ann', count: 3, flag: true },
        { name: 'Ann', count: 3, flag: false },
        { name: 'Ann', count: 3, color: 'green' },
        { name: 'Ann', count: 3, color: 'blue' },
        { name: 'Ann', count: 3, town: 'Ružomberok' },
        { name: 'Ann', count: 3, town: 'Liptov' },
        { name: 'Ann', count: 3, other: 1 },
      ],
    )
  })

  test('null, required and types', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        required: ['a'],
        properties: { a: { type: ['string', 'null'] }, b: { type: 'integer' }, c: { type: 'number', nullable: true } },
      },
      [{ a: 'x' }, { a: null }, {}, { a: 'x', b: null }, { a: 'x', b: 'two' }, { a: 'x', c: null }, { a: 'x', c: 1.5 }],
    )
  })

  test('arrays: length, unique values and unique objects, arrays of arrays', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        properties: {
          tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3, uniqueItems: true },
          points: {
            type: 'array',
            uniqueItems: true,
            items: { ...closed, required: ['x', 'y'], properties: { x: { type: 'integer' }, y: { type: 'integer' } } },
          },
          matrix: { type: 'array', items: { type: 'array', items: { type: 'integer' }, maxItems: 2 } },
          none: { type: 'array', items: false },
        },
      },
      [
        { tags: ['a'] },
        { tags: ['a', 'b', 'c', 'd'] },
        { tags: ['a', 'a'] },
        {
          points: [
            { x: 1, y: 2 },
            { x: 2, y: 1 },
          ],
        },
        {
          points: [
            { x: 1, y: 2 },
            { x: 1, y: 2 },
          ],
        },
        { points: [{ x: 1 }] },
        { matrix: [[1, 2], [3]] },
        { matrix: [[1, 2, 3]] },
        { matrix: [[1, 'x']] },
        { none: [] },
        { none: [1] },
      ],
    )
  })

  test('a required array keeps minItems, also against an empty array', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        required: ['tags'],
        properties: { tags: { type: 'array', items: { type: 'string' }, minItems: 1 } },
      },
      [{ tags: ['a'] }, { tags: [] }, {}],
    )
  })

  test('several types: each keyword applies to its own type', async () => {
    await expectSameVerdicts(
      {
        ...closed,
        properties: {
          v: { type: ['string', 'integer'], minLength: 2, maximum: 5 },
          w: { enum: ['a', 1] },
        },
      },
      [{ v: 'ab' }, { v: 'a' }, { v: 3 }, { v: 9 }, { v: 1.5 }, { w: 'a' }, { w: 1 }, { w: 'b' }, { w: 2 }],
    )
  })

  test('$ref, shared and recursive', async () => {
    await expectSameVerdicts(
      {
        $defs: {
          node: {
            ...closed,
            required: ['name'],
            properties: { name: { type: 'string' }, children: { type: 'array', items: { $ref: '#/$defs/node' } } },
          },
          zip: { type: 'string', pattern: '^[0-9]{5}$' },
        },
        ...closed,
        properties: { tree: { $ref: '#/$defs/node' }, home: { $ref: '#/$defs/zip' }, work: { $ref: '#/$defs/zip' } },
      },
      [
        { tree: { name: 'a', children: [{ name: 'b', children: [{ name: 'c' }] }] } },
        { tree: { name: 'a', children: [{ children: [] }] } },
        { home: '03401', work: '03101' },
        { home: '3401' },
      ],
    )
  })

  test('boolean subschemas and open objects', async () => {
    await expectSameVerdicts({ ...closed, properties: { anything: true, never: false, meta: { type: 'object' } } }, [
      { anything: { x: [1, 2] } },
      { anything: 'text' },
      { never: 1 },
      { meta: { a: 1, b: { c: true } } },
    ])
  })

  test('formats', async () => {
    const format = (name: string) => ({ type: 'string', format: name }) as const
    await expectSameVerdicts(
      {
        ...closed,
        properties: Object.fromEntries(
          [
            'date',
            'time',
            'date-time',
            'duration',
            'email',
            'hostname',
            'ipv4',
            'ipv6',
            'uuid',
            'uri',
            'json-pointer',
            'byte',
          ].map((name) => [name, format(name)]),
        ),
      },
      [
        { date: '2026-02-28' },
        { date: '2026-02-30' },
        { date: '26-02-28' },
        { time: '10:30:00Z' },
        { time: '10:30:00+01:00' },
        { time: '10:30:00' },
        { time: '25:00:00Z' },
        { 'date-time': '2026-03-15T10:30:00Z' },
        { 'date-time': '2026-03-15T10:30:00' },
        { duration: 'P3W' },
        { duration: 'P1Y2M3DT4H5M6S' },
        { duration: 'PT' },
        { duration: 'P' },
        { email: 'meno@ruzomberok.sk' },
        { email: 'meno@ruzomberok' },
        { email: 'me no@ruzomberok.sk' },
        { hostname: 'ruzomberok.sk' },
        { hostname: '-ruzomberok.sk' },
        { ipv4: '192.168.0.1' },
        { ipv4: '256.0.0.1' },
        { ipv6: '2001:db8::1' },
        { ipv6: '::ffff:192.168.0.1' },
        { ipv6: '2001:db8:::1' },
        { uuid: '123e4567-e89b-12d3-a456-426614174000' },
        { uuid: '123e4567' },
        { uri: 'https://ruzomberok.sk/a?b=1' },
        { uri: 'ruzomberok.sk' },
        { 'json-pointer': '/a/b~1c' },
        { 'json-pointer': 'a/b' },
        { byte: 'aGVsbG8=' },
        { byte: 'aGVsbG8' },
      ],
    )
  })
})
