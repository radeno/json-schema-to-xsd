import { describe, expect, test } from 'vitest'
import { draftOf, type JsonSchema, toModel } from '../src/index.ts'
import { expectSameVerdicts } from './support/verdicts.ts'

const closed = { type: 'object', additionalProperties: false } as const
const issues = (schema: JsonSchema, draft?: Parameters<typeof toModel>[1]) =>
  toModel(schema, draft).issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.keyword}`)

describe('the draft a schema declares', () => {
  test.each([
    ['http://json-schema.org/draft-04/schema#', 'draft-04'],
    ['http://json-schema.org/draft-06/schema#', 'draft-06'],
    ['http://json-schema.org/draft-07/schema', 'draft-07'],
    ['https://json-schema.org/draft/2019-09/schema', '2019-09'],
    ['https://json-schema.org/draft/2020-12/schema', '2020-12'],
    ['https://json-schema.org/v1/2026', 'v1/2026'],
    ['https://json-schema.org/v1', 'v1/2026'],
    ['https://spec.openapis.org/oas/3.1/dialect/base', undefined],
    [undefined, undefined],
  ])('%s', (uri, draft) => {
    expect(draftOf(uri)).toBe(draft)
  })

  test('draft 3 is refused', () => {
    expect(() => toModel({ $schema: 'http://json-schema.org/draft-03/schema#' })).toThrow(/draft 3/)
  })

  test('keywords of a later draft are ignored and reported', () => {
    const schema: JsonSchema = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      ...closed,
      properties: {
        a: { type: 'string' },
        list: { type: 'array', prefixItems: [{ type: 'string' }], contains: { const: 'x' }, minContains: 2 },
      },
      dependentRequired: { a: ['list'] },
    }
    expect(issues(schema)).toEqual(['(root): dependentRequired', 'list: prefixItems', 'list: minContains'])
    expect(toModel(schema).schema.dependentRequired).toBeUndefined()
  })

  test('the draft option overrides $schema', () => {
    expect(
      issues({ $schema: 'https://json-schema.org/draft/2020-12/schema', prefixItems: [] }, { draft: '2019-09' }),
    ).toEqual(['(root): prefixItems'])
  })

  test('without $schema, keywords of every draft apply', () => {
    expect(
      issues({
        ...closed,
        properties: { list: { type: 'array', items: [{ type: 'string' }], additionalItems: false } },
        dependentRequired: { list: ['x'] },
      }),
    ).toEqual([])
  })

  test('2020-12: items as an array is an error, additionalItems is not a keyword', () => {
    const $schema = 'https://json-schema.org/draft/2020-12/schema'
    expect(() => toModel({ $schema, properties: { l: { items: [{ type: 'string' }] } } })).toThrow(/prefixItems/)
    expect(issues({ $schema, properties: { l: { additionalItems: false } } })).toEqual(['l: additionalItems'])
  })

  test('unevaluated keywords and dynamic references are reported in any draft', () => {
    expect(
      issues({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        ...closed,
        properties: { a: { type: 'object', unevaluatedProperties: false }, b: { $dynamicRef: '#node' } },
        unevaluatedItems: false,
      }),
    ).toEqual(['(root): unevaluatedItems', 'a: unevaluatedProperties', 'b: $dynamicRef'])
  })
})

describe('XSD and the validator of each draft agree', () => {
  test('draft-04: boolean exclusive bounds; const applies (as in ajv)', async () => {
    await expectSameVerdicts(
      {
        $schema: 'http://json-schema.org/draft-04/schema#',
        ...closed,
        properties: {
          n: { type: 'number', minimum: 0, exclusiveMinimum: true, maximum: 10, exclusiveMaximum: true },
          c: { type: 'string', const: 'x' },
        },
      },
      [{ n: 5 }, { n: 0 }, { n: 10 }, { c: 'x' }, { c: 'y' }],
    )
  })

  test('draft-06: if/then/else applies (as in ajv), dependentRequired not', async () => {
    await expectSameVerdicts(
      {
        $schema: 'http://json-schema.org/draft-06/schema#',
        ...closed,
        properties: { a: { type: 'string' }, b: { type: 'string' } },
        if: { required: ['a'] },
        then: { required: ['b'] },
        dependentRequired: { b: ['a'] },
      },
      [{ a: '1' }, { a: '1', b: '2' }, { b: '2' }, {}],
      { only: '1.1' },
    )
  })

  test('draft-07: items as an array is a tuple; prefixItems and dependentRequired are not keywords', async () => {
    await expectSameVerdicts(
      {
        $schema: 'http://json-schema.org/draft-07/schema#',
        ...closed,
        properties: {
          a: { type: 'string' },
          tuple: { type: 'array', items: [{ type: 'string' }, { type: 'integer' }], additionalItems: false },
          list: { type: 'array', prefixItems: [{ type: 'string' }] },
        },
        dependentRequired: { a: ['tuple'] },
      },
      [{ tuple: ['a', 1] }, { tuple: ['a', 'b'] }, { tuple: ['a', 1, 2] }, { list: [1] }, { a: 'x' }],
      { only: '1.1' },
    )
  })

  test('2019-09: dependentRequired and minContains are keywords, prefixItems not', async () => {
    await expectSameVerdicts(
      {
        $schema: 'https://json-schema.org/draft/2019-09/schema',
        ...closed,
        properties: {
          a: { type: 'string' },
          b: { type: 'string' },
          list: { type: 'array', items: { type: 'integer' }, prefixItems: [{ type: 'string' }] },
        },
        dependentRequired: { a: ['b'] },
      },
      [{ a: '1', b: '2' }, { list: [1] }, { a: '1' }],
      { only: '1.1' },
    )
  })
})

describe('v1/2026 (the stable release in development, spec as of 2026-11-19)', () => {
  const $schema = 'https://json-schema.org/v1/2026'

  test('keywords outside v1 are reported (v1 validators refuse the schema); x- keywords are free', () => {
    expect(
      issues({
        $schema,
        ...closed,
        'x-ui': { widget: 'select' },
        definitions: {},
        properties: { a: { type: 'string', nullable: true }, l: { type: 'array', additionalItems: false } },
      }),
    ).toEqual(['(root): definitions', 'a: nullable', 'l: additionalItems'])
  })

  test('items as an array is an error; propertyDependencies (a proposal) is reported', () => {
    expect(() => toModel({ $schema, properties: { l: { items: [{ type: 'string' }] } } })).toThrow(/prefixItems/)
    expect(issues({ $schema, propertyDependencies: { kind: { a: { required: ['x'] } } } })).toEqual([
      '(root): propertyDependencies',
    ])
  })

  test('the same verdicts as 2020-12', async () => {
    await expectSameVerdicts(
      {
        $schema,
        ...closed,
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1 },
          pair: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], items: false },
        },
        dependentRequired: { pair: ['name'] },
      },
      [{ name: 'a' }, { name: '' }, { name: 'a', pair: ['x', 1] }, { name: 'a', pair: ['x', 'y'] }, {}],
      { only: '1.1' },
    )
  })
})
