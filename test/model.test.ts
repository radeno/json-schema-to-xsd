import { describe, expect, test } from 'vitest'
import { type JsonSchema, type ModelNode, mergedProperties, toModel } from '../src/index.ts'

const keys = (nodes: readonly ModelNode[]): string[] => nodes.map((node) => node.key)
const only = (schema: JsonSchema): ModelNode => {
  const [node] = toModel({ type: 'object', properties: { field: schema } }).children
  if (!node) throw new Error('no node')
  return node
}

describe('composition', () => {
  const schema: JsonSchema = {
    type: 'object',
    properties: { a: { type: 'string' } },
    required: ['a'],
    allOf: [{ properties: { b: { type: 'string' } }, required: ['b'] }],
    if: { properties: { a: { const: 'x' } } },
    then: { properties: { c: { type: 'string' } }, required: ['c'] },
    else: { properties: { d: { type: 'string' } } },
    oneOf: [{ properties: { e: { type: 'string' } }, required: ['e'] }],
    anyOf: [{ properties: { f: { type: 'string' } } }],
  }

  test('own properties first, then then, else, allOf, oneOf, anyOf', () => {
    expect(keys(toModel(schema).children)).toEqual(['a', 'c', 'd', 'b', 'e', 'f'])
  })

  test('only the object itself and allOf make an element required', () => {
    expect(
      toModel(schema)
        .children.filter((n) => n.required)
        .map((n) => n.key),
    ).toEqual(['a', 'b'])
  })

  test('a branch refines a property but does not replace it', () => {
    const { properties } = mergedProperties({
      type: 'object',
      properties: { typ: { type: 'string', title: 'Typ' } },
      if: { properties: { typ: { const: 'vznik' } } },
      then: { properties: { typ: { const: 'vznik' } } },
    })
    expect(properties).toEqual([['typ', { type: 'string', title: 'Typ' }]])
  })
})

describe('types', () => {
  test('nullable from a type array and from OpenAPI nullable', () => {
    expect(only({ type: ['string', 'null'] })).toMatchObject({ kind: 'value', type: 'string', nullable: true })
    expect(only({ type: ['null', 'integer'] })).toMatchObject({ type: 'integer', nullable: true })
    expect(only({ type: 'string', nullable: true })).toMatchObject({ nullable: true })
  })

  test('a schema with properties but no type is an object', () => {
    expect(only({ properties: { x: { type: 'string' } } })).toMatchObject({ kind: 'object' })
  })

  test('the type is inferred from const or enum', () => {
    expect(only({ const: true })).toMatchObject({ type: 'boolean' })
    expect(only({ enum: [1, 2] })).toMatchObject({ type: 'integer' })
    expect(only({ enum: [1.5] })).toMatchObject({ type: 'number' })
  })

  test('arrays repeat their item element', () => {
    expect(
      only({ type: 'array', title: 'Dogs', items: { type: 'object', title: 'Dog', properties: {} } }),
    ).toMatchObject({ kind: 'object', array: true, itemTitle: 'Dog', minOccurs: 0, maxOccurs: 'unbounded' })
    expect(only({ type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', format: 'date' } })).toMatchObject({
      kind: 'value',
      format: 'date',
      // optional: in XML a missing array and an empty one are both no element
      minOccurs: 0,
      maxOccurs: 3,
    })
  })
})

describe('choices and constraints', () => {
  test('oneOf consts give values with titles, enum wins over oneOf for the values', () => {
    expect(
      only({
        type: 'string',
        enum: ['a', 'b'],
        oneOf: [
          { const: 'a', title: 'Alfa' },
          { const: 'b', title: 'Beta' },
        ],
      }),
    ).toMatchObject({
      choices: [
        { value: 'a', title: 'Alfa' },
        { value: 'b', title: 'Beta' },
      ],
    })
    expect(only({ const: 'x' })).toMatchObject({ choices: [{ value: 'x' }] })
  })

  test('draft 4 boolean exclusive bounds become numeric ones', () => {
    expect(
      only({ type: 'number', minimum: 0, exclusiveMinimum: true, maximum: 9, exclusiveMaximum: false }),
    ).toMatchObject({
      constraints: { exclusiveMinimum: 0, maximum: 9 },
    })
  })
})

describe('$ref', () => {
  const address: JsonSchema = { type: 'object', properties: { city: { type: 'string' } } }

  test('local references to $defs and definitions are resolved, with sibling keywords', () => {
    const model = toModel({
      $defs: { address },
      definitions: { name: { type: 'string', maxLength: 5 } },
      type: 'object',
      properties: { home: { $ref: '#/$defs/address', title: 'Home' }, name: { $ref: '#/definitions/name' } },
    })
    expect(model.children[0]).toMatchObject({ kind: 'object', title: 'Home', children: [{ key: 'city' }] })
    expect(model.children[1]).toMatchObject({ kind: 'value', constraints: { maxLength: 5 } })
  })

  test('a reference back to an ancestor becomes a ref node; remote references are refused', () => {
    const tree = toModel({
      $defs: { node: { type: 'object', properties: { name: { type: 'string' }, child: { $ref: '#/$defs/node' } } } },
      type: 'object',
      properties: { root: { $ref: '#/$defs/node' } },
    })
    expect(tree.children[0]).toMatchObject({
      kind: 'object',
      ref: '#/$defs/node',
      children: [{ key: 'name' }, { key: 'child', kind: 'ref', ref: '#/$defs/node' }],
    })
    expect(() => toModel({ type: 'object', properties: { x: { $ref: 'other.json' } } })).toThrow(/Only local/)
  })
})

test('element names and paths', () => {
  const model = toModel(
    { type: 'object', properties: { person: { type: 'object', properties: { firstName: { type: 'string' } } } } },
    { elementName: (key) => key.toUpperCase() },
  )
  expect(model.children[0]).toMatchObject({
    name: 'PERSON',
    path: ['person'],
    children: [{ name: 'FIRSTNAME', path: ['person', 'firstName'] }],
  })
})
