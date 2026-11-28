import { validateXML } from 'xmllint-wasm'

/**
 * Validates documents against an XSD with libxml2 (WebAssembly, no system xmllint needed).
 * Returns, for each document, whether it is valid and the messages about it.
 */
export const validateAll = async (
  xsd: string,
  documents: readonly string[],
): Promise<{ valid: boolean; errors: string[] }[]> => {
  const files = documents.map((contents, index) => ({ fileName: `doc${index}.xml`, contents }))
  const result = await validateXML({ schema: { fileName: 'schema.xsd', contents: xsd }, xml: files })
  const compileError = result.errors.find(
    (error) => error.loc?.fileName === 'schema.xsd' || /failed to compile/.test(error.rawMessage),
  )
  if (compileError) throw new Error(`XSD does not compile: ${compileError.rawMessage}`)
  return files.map(({ fileName }) => {
    const errors = result.errors.filter((error) => error.loc?.fileName === fileName).map((error) => error.message)
    return { valid: errors.length === 0, errors }
  })
}
