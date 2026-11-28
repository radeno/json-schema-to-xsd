import Ajv07 from 'ajv'
import { Ajv2019 } from 'ajv/dist/2019.js'
import { Ajv2020 } from 'ajv/dist/2020.js'
import draft06 from 'ajv/dist/refs/json-schema-draft-06.json' with { type: 'json' }
import Ajv04 from 'ajv-draft-04'
import addFormats from 'ajv-formats'
import { expect } from 'vitest'
import { type Draft, draftOf, type JsonSchema, toModel, toXsd } from '../../src/index.ts'
import { toXml } from './instance.ts'
import { xerces } from './xerces.ts'
import { validateAll } from './xmllint.ts'

type Validator = { compile: (schema: JsonSchema) => (data: unknown) => unknown }

/** ajv for the draft the schema declares (2020-12 without one, and for v1/2026, which ajv does not know yet). */
const ajvFor = (draft: Draft | undefined): Validator => {
  const options = { strict: false, allErrors: true }
  const ajv =
    draft === 'draft-04'
      ? new Ajv04.default(options)
      : draft === 'draft-06'
        ? new Ajv07.default(options).addMetaSchema(draft06)
        : draft === 'draft-07'
          ? new Ajv07.default(options)
          : draft === '2019-09'
            ? new Ajv2019(options)
            : new Ajv2020(options)
  addFormats.default(ajv as never)
  return ajv as unknown as Validator
}

/**
 * The promise of the package: for the same document, the generated XSD and a JSON Schema validator of the
 * schema's draft agree on valid or not. XSD 1.0 is validated with libxml2; with XERCES_HOME set, the XSD 1.1
 * output with Xerces as well.
 */
export const expectSameVerdicts = async (
  schema: JsonSchema,
  documents: readonly unknown[],
  { only }: { only?: '1.1' } = {},
): Promise<void> => {
  const model = toModel(schema)
  const draft = draftOf(schema.$schema)
  const { $schema: _, ...withoutSchema } = schema
  const validate = ajvFor(draft).compile(draft === 'v1/2026' ? withoutSchema : schema)
  const verdicts = documents.map((document) => validate(document) === true)
  const compare = (results: readonly { valid: boolean; errors: string[] }[], version: string) =>
    documents.flatMap((document, i) =>
      verdicts[i] === results[i]?.valid
        ? []
        : [{ version, document: JSON.stringify(document), ajv: verdicts[i], errors: results[i]?.errors }],
    )
  const xsd = toXsd(model, { rootElement: 'root', targetNamespace: 'urn:test' })
  if (only === undefined)
    expect(
      compare(
        await validateAll(
          xsd,
          documents.map((document) => toXml(model, document)),
        ),
        '1.0',
      ),
    ).toEqual([])
  if (xerces === undefined) return
  const xsd11 = toXsd(model, { rootElement: 'root', targetNamespace: 'urn:test', version: '1.1' })
  const xml = documents.map((document) => toXml(model, document, { others: true }))
  expect(compare(await xerces(xsd11, xml), '1.1')).toEqual([])
}
