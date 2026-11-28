import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, test } from 'vitest'
import { type JsonSchema, jsonSchemaToXsd } from '../src/index.ts'

// What an XML validator does with the generated XSD: it must compile, accept a valid document and reject each
// violated restriction. Needs xmllint (libxml2); skipped when it is not installed.
const hasXmllint = spawnSync('xmllint', ['--version']).status === 0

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

describe.skipIf(!hasXmllint)('xmllint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'json-schema-to-xsd-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const xsdPath = join(dir, 'schema.xsd')
  writeFileSync(xsdPath, jsonSchemaToXsd(schema, { rootElement: 'form', targetNamespace: 'urn:test' }))

  const validate = (fields: Record<string, string | string[] | null>): { valid: boolean; error: string } => {
    const body = Object.entries(fields)
      .flatMap(([name, value]) =>
        value === null
          ? [`<${name} xsi:nil="true"/>`]
          : (Array.isArray(value) ? value : [value]).map((v) => `<${name}>${v}</${name}>`),
      )
      .join('')
    const xmlPath = join(dir, 'doc.xml')
    writeFileSync(
      xmlPath,
      `<form xmlns="urn:test" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${body}</form>`,
    )
    const r = spawnSync('xmllint', ['--noout', '--schema', xsdPath, xmlPath], { encoding: 'utf8' })
    return { valid: r.status === 0, error: r.stderr }
  }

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

  test('the XSD compiles', () => {
    expect(() => execFileSync('xmllint', ['--noout', '--schema', xsdPath, xsdPath], { stdio: 'pipe' })).not.toThrow(
      /failed to compile/,
    )
  })

  test('a valid document passes', () => {
    expect(validate(valid)).toEqual({ valid: true, error: expect.any(String) })
  })

  test.each([
    ['declaration', 'false', 'pattern'],
    ['town', 'Liptov', 'enumeration'],
    ['nights', '-1', 'minInclusive'],
    ['amount', '0', 'minExclusive'],
    ['amount', '1.505', 'fractionDigits'],
    ['zip', '0340', 'minLength'],
    ['date', '1999-05-01', 'pattern'],
    ['languages', ['de'], 'enumeration'],
  ] as const)('%s = %s is rejected by %s', (field, value, facet) => {
    const result = validate({ ...valid, [field]: value })
    expect(result.valid).toBe(false)
    expect(result.error).toContain(`facet '${facet}'`)
  })
})
