import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

/**
 * Validates documents against an XSD 1.1 with Xerces-J (the xml-schema-1.1 build), the one free XSD 1.1
 * validator. Needs Java and XERCES_HOME pointing at the unpacked Xerces; `xerces` is undefined without it.
 */
const home = process.env.XERCES_HOME

const JARS = [
  'xercesImpl.jar',
  'xml-apis.jar',
  'xercesSamples.jar',
  'org.eclipse.wst.xml.xpath2.processor_1.2.1.jar',
  'cupv10k-runtime.jar',
  'icu4j.jar',
]

const validateAll = async (
  xsd: string,
  documents: readonly string[],
): Promise<{ valid: boolean; errors: string[] }[]> => {
  const dir = await mkdtemp(join(tmpdir(), 'xsd11-'))
  try {
    const schema = join(dir, 'schema.xsd')
    await writeFile(schema, xsd)
    const files = await Promise.all(
      documents.map(async (contents, index) => {
        const file = join(dir, `doc${index}.xml`)
        await writeFile(file, contents)
        return file
      }),
    )
    const classpath = JARS.map((jar) => join(home as string, jar)).join(':')
    const { stdout, stderr } = await promisify(execFile)(
      'java',
      ['-cp', classpath, 'jaxp.SourceValidator', '-xsd11', '-a', schema, '-i', ...files],
      { maxBuffer: 64 * 1024 * 1024 },
    )
    const lines = `${stdout}\n${stderr}`.split('\n').filter((line) => /^\[(Error|Fatal Error)\]/.test(line))
    const schemaErrors = lines.filter((line) => line.includes('schema.xsd:'))
    if (schemaErrors.length > 0) throw new Error(`XSD does not compile: ${schemaErrors.join('\n')}`)
    return files.map((_, index) => {
      const errors = lines.filter((line) => line.includes(`doc${index}.xml:`))
      return { valid: errors.length === 0, errors }
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export const xerces: typeof validateAll | undefined = home === undefined ? undefined : validateAll
