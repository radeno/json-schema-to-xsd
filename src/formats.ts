import { xsdPattern } from './pattern.ts'

/** A built-in XSD type this package maps to. */
export type BuiltinType =
  | 'xs:string'
  | 'xs:decimal'
  | 'xs:integer'
  | 'xs:int'
  | 'xs:long'
  | 'xs:boolean'
  | 'xs:date'
  | 'xs:time'
  | 'xs:dateTime'
  | 'xs:anyURI'

/** How a JSON Schema `format` is written in XSD. */
export interface XsdFormat {
  /** the type of the element, or the base of the restriction when there are facets */
  readonly type: string
  /**
   * The built-in type `type` is (or restricts), which decides which facets can be added (a custom e-mail type
   * based on `xs:string` allows a length). Omit for a complex type: no restriction is added at all.
   */
  readonly base?: BuiltinType
  /** an XSD pattern (XSD syntax) every value must match, in addition to the one in the schema */
  readonly pattern?: string
  readonly minLength?: number
  readonly maxLength?: number
}

/** A pattern written as a case-insensitive ECMAScript regex, as ajv-formats has it, in XSD syntax. */
const insensitive = (source: string): string =>
  xsdPattern(
    source.replace(
      /\[([^\]]*)\]/g,
      (_, body: string) => `[${body.replace(/a-z/g, 'a-zA-Z').replace(/a-f/g, 'a-fA-F')}]`,
    ),
  )

const OCTET = '(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
const IPV4 = `(${OCTET}\\.){3}${OCTET}`
const H16 = '[0-9a-fA-F]{1,4}'

/**
 * Formats with the same meaning as in ajv-formats (the most used JSON Schema validator): a value valid there is
 * valid here and the other way round, except where noted in the README.
 */
export const DEFAULT_FORMATS: Readonly<Record<string, XsdFormat>> = {
  // ajv: four-digit year, valid day of month; xs:date checks the day, the pattern the year and no time zone
  date: { type: 'xs:date', base: 'xs:date', pattern: '[0-9]{4}-[0-9]{2}-[0-9]{2}' },
  // ajv (RFC 3339): a time zone is required
  time: { type: 'xs:time', base: 'xs:time', pattern: '.*(Z|[+\\-][0-9]{2}:[0-9]{2})' },
  'date-time': { type: 'xs:dateTime', base: 'xs:dateTime', pattern: '[0-9]{4}-.*(Z|[+\\-][0-9]{2}:[0-9]{2})' },
  // ajv's pattern without its lookaheads: not empty, and T must be followed by a time part
  duration: {
    type: 'xs:string',
    base: 'xs:string',
    pattern:
      'P([0-9]+W|([0-9]+Y([0-9]+M)?([0-9]+D)?|[0-9]+M([0-9]+D)?|[0-9]+D)(T([0-9]+H([0-9]+M)?([0-9]+S)?|[0-9]+M([0-9]+S)?|[0-9]+S))?|T([0-9]+H([0-9]+M)?([0-9]+S)?|[0-9]+M([0-9]+S)?|[0-9]+S))',
  },
  // ajv: an absolute URI, i.e. with a scheme
  uri: { type: 'xs:anyURI', base: 'xs:anyURI', pattern: '[a-zA-Z][a-zA-Z0-9+\\-.]*:.*' },
  'uri-reference': { type: 'xs:anyURI', base: 'xs:anyURI' },
  iri: { type: 'xs:anyURI', base: 'xs:anyURI', pattern: '[a-zA-Z][a-zA-Z0-9+\\-.]*:.*' },
  'iri-reference': { type: 'xs:anyURI', base: 'xs:anyURI' },
  email: {
    type: 'xs:string',
    base: 'xs:string',
    pattern: insensitive(
      "^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$",
    ),
  },
  // ajv's length lookahead (1–253 without a trailing dot) as length facets
  hostname: {
    type: 'xs:string',
    base: 'xs:string',
    pattern: insensitive('^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[-0-9a-z]{0,61}[0-9a-z])?)*\\.?$'),
    minLength: 1,
    maxLength: 254,
  },
  ipv4: { type: 'xs:string', base: 'xs:string', pattern: IPV4 },
  ipv6: {
    type: 'xs:string',
    base: 'xs:string',
    pattern: [
      `(${H16}:){7}(${H16}|:)`,
      `(${H16}:){6}(:${H16}|${IPV4}|:)`,
      `(${H16}:){5}((:${H16}){1,2}|:${IPV4}|:)`,
      `(${H16}:){4}((:${H16}){1,3}|(:${H16})?:${IPV4}|:)`,
      `(${H16}:){3}((:${H16}){1,4}|(:${H16}){0,2}:${IPV4}|:)`,
      `(${H16}:){2}((:${H16}){1,5}|(:${H16}){0,3}:${IPV4}|:)`,
      `(${H16}:){1}((:${H16}){1,6}|(:${H16}){0,4}:${IPV4}|:)`,
      `:((:${H16}){1,7}|(:${H16}){0,5}:${IPV4}|:)`,
    ]
      .map((alternative) => `(${alternative})`)
      .join('|'),
  },
  uuid: {
    type: 'xs:string',
    base: 'xs:string',
    pattern: '([uU][rR][nN]:[uU][uU][iI][dD]:)?[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}',
  },
  // ajv: ^(?:\/(?:[^~/]|~0|~1)*)*$, written without a repeated group inside a repeated group, which libxml2 gets wrong
  'json-pointer': { type: 'xs:string', base: 'xs:string', pattern: '(/([^~]|~[01])*)?' },
  byte: {
    type: 'xs:string',
    base: 'xs:string',
    pattern: insensitive('^(?:[a-z0-9+/]{4})*(?:[a-z0-9+/]{2}==|[a-z0-9+/]{3}=)?$'),
  },
  // OpenAPI number formats
  int32: { type: 'xs:int', base: 'xs:int' },
  int64: { type: 'xs:long', base: 'xs:long' },
}
