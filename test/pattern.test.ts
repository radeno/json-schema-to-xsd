import { describe, expect, test } from 'vitest'
import { escapeAttribute, PatternError, toModel, toXsdTypes, xsdPattern } from '../src/index.ts'
import { validateAll } from './support/xmllint.ts'

const escapeText = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

/**
 * The translated pattern must accept exactly the values the JSON Schema pattern accepts: JSON Schema validators
 * use ECMAScript regular expressions that match anywhere in the value, the XSD one must match the whole value.
 */
const expectSameAsJsonSchema = async (pattern: string, values: readonly string[]) => {
  const xsd =
    '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="v"><xs:simpleType>' +
    `<xs:restriction base="xs:string"><xs:pattern value="${escapeAttribute(xsdPattern(pattern))}"/></xs:restriction>` +
    '</xs:simpleType></xs:element></xs:schema>'
  const results = await validateAll(
    xsd,
    values.map((value) => `<v>${escapeText(value)}</v>`),
  )
  const jsonSchema = new RegExp(pattern, 'u')
  expect(Object.fromEntries(values.map((value, i) => [value, results[i]?.valid]))).toEqual(
    Object.fromEntries(values.map((value) => [value, jsonSchema.test(value)])),
  )
}

describe('the XSD pattern accepts the same values as the JSON Schema pattern', () => {
  test.each([
    ['^[1-4]/[0-9]{4}$', ['3/2026', '5/2026', 'x3/2026', '3/20266']],
    ['[0-9]{4}', ['ab1234cd', '1234', 'ab12']],
    ['^a|b$', ['axx', 'xxb', 'xax', 'ab']],
    ['^\\d+$', ['123', '١٢٣', '12a']],
    ['^\\w+$', ['abc_1', 'čšž', 'a-b']],
    ['^(?:ab)+$', ['abab', 'aba', '']],
    ['^(?<year>[0-9]{4})-[0-9]{2}$', ['2026-11', '26-11']],
    ['^a.*?b$', ['axxb', 'ab', 'axx']],
    ['^https?:\\/\\/.+$', ['https://x.sk', 'http://x', 'ftp://x']],
    ['^[0-9]+\\$$', ['12$', '12']],
    ['^\\^x$', ['^x', 'x']],
    ['^[a\\-z]$', ['-', 'a', 'b']],
    ['^\\p{Lu}+$', ['ÁČ', 'ab', 'Ab']],
    ['^\\s*$', ['  ', '', ' x ']],
    ['^[^0-9]+$', ['abc', 'a1']],
    ['^\\.', ['.abc', 'a.bc']],
    ['^[A-Z]{2}\\d{2}( ?\\d{4}){5}$', ['SK31 1200 0000 1987 4263 7541', 'SK3112000000198742637541', 'SK31']],
  ])('%s', async (pattern, values) => {
    await expectSameAsJsonSchema(pattern, values)
  })
})

describe('the translation', () => {
  test.each([
    ['^[1-4]/[0-9]{4}$', '[1-4]/[0-9]{4}'],
    ['[0-9]{4}', '[\\s\\S]*[0-9]{4}[\\s\\S]*'],
    ['^\\d{3}$', '[0-9]{3}'],
    ['^(?:a|b)+?$', '(a|b)+'],
    ['^a\\/b\\$$', 'a/b$'],
    ['', '[\\s\\S]*'],
  ])('%s -> %s', (pattern, expected) => {
    expect(xsdPattern(pattern)).toBe(expected)
  })
})

describe('what XSD 1.0 cannot express is refused', () => {
  test.each([
    ['^(?!SK)', 'lookahead'],
    ['(?<=a)b', 'lookbehind'],
    ['\\bword', '\\b'],
    ['^(a)\\1$', 'backreference'],
    ['a^b', 'inside the pattern'],
    ['^\\p{Script=Latin}+$', 'Script=Latin'],
    ['^[\\Da]$', '\\D inside'],
    ['^(', 'not a valid regular expression'],
  ])('%s', (pattern, reason) => {
    expect(() => xsdPattern(pattern)).toThrow(PatternError)
    expect(() => xsdPattern(pattern)).toThrow(reason)
  })

  test('the error names the property', () => {
    expect(() =>
      toXsdTypes(toModel({ type: 'object', properties: { iban: { type: 'string', pattern: '^(?!SK)' } } })),
    ).toThrow('(property "iban")')
  })
})
