import { describe, expect, test } from 'vitest'
import { type JsonSchema, jsonSchemaToXsd } from '../src/index.ts'
import { validateAll } from './support/xmllint.ts'

// What an XML validator does with the generated XSD: it must compile, accept a valid document and reject each
// violated restriction. libxml2 as WebAssembly, so no system xmllint is needed.
const schema: JsonSchema = {
  type: 'object',
  required: ['declaration', 'town', 'nights', 'amount', 'zip', 'date'],
  properties: {
    declaration: { type: 'boolean', const: true },
    town: { type: 'string', const: 'Ružomberok' },
    nights: { type: 'integer', minimum: 0, maximum: 365 },
    amount: { type: 'number', exclusiveMinimum: 0, multipleOf: 0.01 },
    zip: { type: 'string', minLength: 5, maxLength: 5 },
    date: { type: 'string', format: 'date', pattern: '^20[0-9]{2}-.*$' },
    note: { type: ['string', 'null'] },
    languages: { type: 'array', items: { type: 'string', enum: ['sk', 'cz'] } },
  },
}
const xsd = jsonSchemaToXsd(schema, { rootElement: 'form', targetNamespace: 'urn:test' })

const document = (fields: Record<string, string | readonly string[] | null>): string =>
  `<form xmlns="urn:test" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${Object.entries(fields)
    .flatMap(([name, value]) =>
      value === null
        ? [`<${name} xsi:nil="true"/>`]
        : (typeof value === 'string' ? [value] : value).map((v) => `<${name}>${v}</${name}>`),
    )
    .join('')}</form>`

const valid = {
  declaration: 'true',
  town: 'Ružomberok',
  nights: '152',
  amount: '226.50',
  zip: '03401',
  date: '2026-05-01',
  note: null,
  languages: ['sk', 'cz'],
}

describe('xmllint', () => {
  test('the XSD compiles and a valid document passes', async () => {
    const [result] = await validateAll(xsd, [document(valid)])
    expect(result).toEqual({ valid: true, errors: [] })
  })

  const violations: readonly [string, string | readonly string[], string][] = [
    ['declaration', 'false', 'pattern'],
    ['town', 'Liptov', 'enumeration'],
    ['nights', '-1', 'minInclusive'],
    ['amount', '0', 'minExclusive'],
    ['amount', '1.505', 'fractionDigits'],
    ['zip', '0340', 'minLength'],
    ['date', '1999-05-01', 'pattern'],
    ['languages', ['de'], 'enumeration'],
  ]

  test.each(violations)('%s = %s is rejected by %s', async (field, value, facet) => {
    const [result] = await validateAll(xsd, [document({ ...valid, [field]: value })])
    expect(result?.valid).toBe(false)
    expect(result?.errors.join('\n')).toContain(`facet '${facet}'`)
  })
})
