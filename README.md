# json-schema-to-xsd

Convert a JSON Schema into an XML Schema, so that the same document can be validated as JSON and as XML with
the same result. Everything XSD 1.0 can express is translated; what it cannot is reported, never dropped
silently. With `version: '1.1'`, assertions and open content cover nearly all the rest (see [XSD 1.1](#xsd-11)).

- Tested against [ajv](https://ajv.js.org) (with ajv-formats): for each test document, the generated XSD and ajv
  agree on valid or not (XSD 1.0 with libxml2, XSD 1.1 with Xerces-J)
- One small runtime dependency ([regexpp](https://github.com/eslint-community/regexpp), to translate patterns),
  ESM, Node.js 24+
- JSON Schema drafts 4, 6, 7, 2019-09, 2020-12 and the stable release v1/2026 (as of November 2026), each read by
  its own rules (`$schema`), plus OpenAPI 3.0 `nullable` and number formats

```sh
npm install github:radeno/json-schema-to-xsd
```

Installing from GitHub builds `dist` (the `prepare` script). Yarn 1 runs it only for a git URL, not for the
`github:` shorthand (which it downloads as an archive):

```sh
yarn add git+https://github.com/radeno/json-schema-to-xsd.git#<commit>
```

## Usage

```ts
import { jsonSchemaToXsd } from '@radeno/json-schema-to-xsd'

const xsd = jsonSchemaToXsd(
  {
    type: 'object',
    additionalProperties: false,
    required: ['nights'],
    properties: {
      nights: { type: 'integer', minimum: 0, title: 'Number of nights' },
      arrival: { type: ['string', 'null'], format: 'date' },
    },
  },
  {
    rootElement: 'booking',
    targetNamespace: 'urn:example:booking',
    onUnsupported: (issue) => console.warn(issue.path.join('.'), issue.keyword, issue.message),
  },
)
```

```xml
<?xml version="1.0" encoding="UTF-8"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:example:booking" xmlns="urn:example:booking" xmlns:tns="urn:example:booking" elementFormDefault="qualified">
  <xs:element name="booking" type="RootType"/>
  <xs:simpleType name="NightsType">
    <xs:restriction base="xs:integer">
      <xs:minInclusive value="0"/>
    </xs:restriction>
  </xs:simpleType>
  <xs:simpleType name="ArrivalType">
    <xs:restriction base="xs:date">
      <xs:pattern value="[0-9]{4}-[0-9]{2}-[0-9]{2}"/>
    </xs:restriction>
  </xs:simpleType>
  <xs:complexType name="RootType">
    <xs:sequence>
      <xs:element name="nights" type="NightsType" minOccurs="1" maxOccurs="1"/>
      <xs:element name="arrival" type="ArrivalType" minOccurs="0" maxOccurs="1" nillable="true"/>
    </xs:sequence>
  </xs:complexType>
</xs:schema>
```

### Embedding into your own schema

`toModel` normalises the JSON Schema into a tree of elements; `toXsdParts` returns the type definitions (on one
line, the root type last) and the identity constraints that belong to the root element, ready to be placed into
an `xs:schema` of your own, for example one with a fixed envelope around the document.

```ts
import { toModel, toXsdParts } from '@radeno/json-schema-to-xsd'

const model = toModel(schema, { elementName: (key) => key.charAt(0).toUpperCase() + key.slice(1) })
const { types, rootConstraints } = toXsdParts(model, {
  rootTypeName: 'BodyType',
  formats: {
    email: 'EmailType', // a simple type of yours, derived from xs:string: facets still apply
    file: { type: 'AttachmentType' }, // a complex type of yours: no facets are added
    time: 'xs:time', // the plain built-in type, without the time zone ajv requires
  },
})
```

The model is also what other outputs build on (stylesheets, sample data): every decision about a property
(object, value, any content or recursive reference; types, format, occurrence, nil, restrictions, choices with
their titles) is made there once.

### Options

| Option                                           | Meaning                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------ |
| `elementName`                                    | XML element name of a property (the property name by default)            |
| `typeName`                                       | name of the type at a path (`PersonAddressType` by default)              |
| `rootTypeName`, `rootElement`, `targetNamespace` | the root and the namespace (`toXsd`)                                     |
| `formats`                                        | XSD types for formats, replacing the defaults per format                 |
| `documentation`                                  | write titles, descriptions and choice titles as `xs:annotation`          |
| `arrayItemName`                                  | element of an item of an array of arrays (`item`)                        |
| `namespacePrefix`                                | prefix of the target namespace for identity constraints when embedding   |
| `onUnsupported`                                  | called for each part of the schema the XSD cannot express                |
| `version`                                        | `'1.0'` (default) or `'1.1'`                                             |
| `draft`                                          | the JSON Schema version to read the schema as (its `$schema` by default) |

## JSON Schema versions

The drafts differ: a keyword of a later draft means nothing to a validator of an earlier one, and 2020-12 replaced
`items` as an array (a tuple) with `prefixItems`. The schema is read as the draft its `$schema` names, or the
`draft` option (`'draft-04'`, `'draft-06'`, `'draft-07'`, `'2019-09'`, `'2020-12'`, `'v1/2026'`):

| Keyword                                                                            | Read in                                          |
| ---------------------------------------------------------------------------------- | ------------------------------------------------ |
| `dependentRequired`, `dependentSchemas`, `minContains`, `maxContains`              | 2019-09 and later; ignored before                |
| `prefixItems`                                                                      | 2020-12 and later; ignored before                |
| `items` as an array, `additionalItems`                                             | up to 2019-09; from 2020-12 an error, or ignored |
| `exclusiveMinimum`/`exclusiveMaximum` as booleans (on `minimum`/`maximum`)         | draft 4 (and OpenAPI 3.0)                        |
| `dependencies`                                                                     | all drafts                                       |
| `const`, `contains`, `propertyNames`, `if`/`then`/`else` (added in drafts 6 and 7) | all drafts, as in ajv                            |

A keyword ignored because of the draft is reported through `onUnsupported` (and in `model.issues`): it is most
likely a mistake in the schema. Without `$schema` and `draft`, the keywords of all drafts apply together; they do
not conflict. Draft 3 (`required: true` on a property) is refused. Keywords next to `$ref` apply in every draft,
as in ajv (the specification of drafts 4 to 7 ignores them).

### v1/2026

JSON Schema v1/2026 (`$schema: "https://json-schema.org/v1/2026"`, or `https://json-schema.org/v1` for the latest v1
release) is the first stable release: schemas written for it stay valid in later v1 releases. It is supported as of
2026-11-28, against the specification in development
([json-schema-spec](https://github.com/json-schema-org/json-schema-spec) at commit `6c537d3`, 2026-11-19), which may
still change before it is published:

- arrays as in 2020-12: `prefixItems` for positions, `items` (one schema) for the rest; `items` as an array is an
  error
- the keywords are those of 2020-12; a v1 validator refuses a schema with any other keyword, so each is reported
  (`definitions`, `dependencies`, `nullable`, a keyword of your own), except annotations whose name starts with
  `x-`
- `minContains`/`maxContains` now belong to `contains`: the same result
- `propertyDependencies` is a proposal, not part of v1/2026: it is reported and ignored (use `if`/`then`)

ajv does not support v1/2026 yet; the tests compare with ajv for 2020-12, which gives the same verdicts for these
keywords.

## Mapping

| JSON Schema                                                  | XSD 1.0                                                                                      |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `object`                                                     | `xs:complexType` with an `xs:sequence` in property order                                     |
| `string`, `number`, `integer`, `boolean`                     | `xs:string`, `xs:decimal`, `xs:integer`, `xs:boolean`                                        |
| several types (`["string", "integer"]`)                      | `xs:union`, each member with the restrictions of its own type                                |
| `type: [T, "null"]`, `nullable: true`, `null` in `enum`      | `nillable="true"`                                                                            |
| `required`                                                   | `minOccurs="1"`                                                                              |
| `array`                                                      | the item element repeated; `minItems`/`maxItems` → `minOccurs`/`maxOccurs`                   |
| array of arrays                                              | an element per item holding the inner items (`<item>`)                                       |
| `uniqueItems`                                                | `xs:unique` (items that are values, or objects of required values)                           |
| `enum`, `const`, `oneOf` of `const`s                         | `xs:enumeration` (on `xs:boolean`, which allows none: `xs:pattern` `true\|1`)                |
| `pattern`                                                    | `xs:pattern`, translated (see below)                                                         |
| `minLength`, `maxLength`                                     | `xs:minLength`, `xs:maxLength`                                                               |
| `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum` | `xs:minInclusive`, `xs:maxInclusive`, `xs:minExclusive`, `xs:maxExclusive`                   |
| `multipleOf` 0.1, 0.01, …                                    | `xs:fractionDigits`                                                                          |
| `multipleOf` 2, 5, 10, 20, 50, 100, …                        | `xs:pattern` on the last digits                                                              |
| `allOf`, `anyOf`, `oneOf`, `if`/`then`/`else`                | their properties join the sequence after the object's own                                    |
| local `$ref`                                                 | one named type per referenced schema (`#/$defs/address` → `AddressType`), recursion included |
| `true` / `{}`                                                | `xs:anyType`                                                                                 |
| `false`                                                      | no element                                                                                   |
| `object` without properties, not closed                      | `xs:anyType`                                                                                 |

Facets are only added where XSD allows them (no length on a date, nothing on a complex type), and the
restrictions of a format and of the schema are nested so that both must hold.

### Formats

The same meaning as in ajv-formats:

| Format                                                              | XSD                                                                      |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `date`                                                              | `xs:date`, four-digit year                                               |
| `time`, `date-time`                                                 | `xs:time`, `xs:dateTime`, with a time zone (RFC 3339)                    |
| `duration`                                                          | pattern (weeks included)                                                 |
| `uri`, `iri`                                                        | `xs:anyURI` with a scheme; `uri-reference`, `iri-reference`: `xs:anyURI` |
| `email`, `hostname`, `ipv4`, `ipv6`, `uuid`, `json-pointer`, `byte` | patterns                                                                 |
| `int32`, `int64` (OpenAPI)                                          | `xs:int`, `xs:long`                                                      |

Other formats are annotations, as in JSON Schema: plain `xs:string`.

### Patterns

JSON Schema patterns are ECMAScript regular expressions that match anywhere in the value; an XSD pattern matches the
whole value and has its own syntax. Patterns are parsed and translated so that both accept the same values:

- `^`/`$` at the ends are dropped; a missing one becomes "any characters" (`[0-9]{4}` → `[\s\S]*[0-9]{4}[\s\S]*`)
- `\d` and `\w` become `[0-9]` and `[A-Za-z0-9_]` (in XSD they cover all of Unicode)
- non-capturing and named groups become plain groups, lazy quantifiers greedy (same whole-value matches)
- escapes XSD does not know (`\/`, `\$`, `á`) become the literal characters

What XSD 1.0 cannot express throws a `PatternError` naming the property: lookahead and lookbehind, `\b`,
backreferences, `^`/`$` inside the pattern, set operations (`v` flag) and Unicode properties other than
general categories (`\p{Lu}` works, `\p{Script=Latin}` does not). `\s` stays `\s`, which in XSD is only
space, tab and line breaks.

## XSD 1.1

`version: '1.1'` keeps everything above and adds, for what XSD 1.0 has no form for:

| JSON Schema                                                                  | XSD 1.1                                                   |
| ---------------------------------------------------------------------------- | --------------------------------------------------------- |
| `if`/`then`/`else`, `allOf`, `anyOf`, `oneOf`, `not` (objects and values)    | `xs:assert` on the object (or on the parent, for a value) |
| `dependentRequired`, `dependentSchemas`, `dependencies`                      | `xs:assert`                                               |
| `minProperties`, `maxProperties`, `propertyNames`                            | `xs:assert` on the child elements                         |
| `additionalProperties` not `false`, `patternProperties`                      | `xs:openContent` (interleave, lax) and an `xs:assert`     |
| `contains`, `minContains`, `maxContains`, `prefixItems`, `items` as an array | `xs:assert` on the item elements                          |
| `uniqueItems` of any items                                                   | `xs:assert` with `deep-equal`                             |
| `multipleOf` of any step                                                     | `xs:assert` with `mod`                                    |

The schema declares `vc:minVersion="1.1"`. Assertions are XPath 2.0, evaluated with
`xpathDefaultNamespace="##targetNamespace"`. Text has no JSON type, so a type in a condition is what the text can be
read as (`castable as xs:decimal` for a number), and each keyword applies to its own type as in JSON Schema.

Few validators support XSD 1.1: [Xerces-J](https://xerces.apache.org/xerces2-j/) (the xml-schema-1.1 build) and
Saxon-EE do; libxml2 (`xmllint`, PHP, Python lxml) and .NET do not. Use 1.0 when the XSD is for a system you do not
control.

What stays reported in 1.1: `minItems` on an optional array, objects in `enum`/`const`, format `regex`, and formats
inside conditions (`if: { properties: { a: { format: 'email' } } }`).

## Limits

### Reported through `onUnsupported`

XSD 1.0 has no way to say these; the XSD then accepts more than the JSON Schema:

- requirements inside `if`/`then`/`else`, and `oneOf`/`anyOf` alternatives of objects (their properties become
  optional elements)
- `dependentRequired`, `dependentSchemas`, `dependencies`, `not`, `minProperties`, `maxProperties`, `contains`
- `additionalProperties` other than `false` on an object with properties, `patternProperties`, `propertyNames`
  (the sequence is closed); declare `additionalProperties: false` for an exact match
- items by position (`prefixItems`, `items` as an array)
- `multipleOf` other than the steps above, `uniqueItems` of other items, objects in `enum`/`const`, format `regex`
- `minItems` on an **optional** array (see below)

In any XSD version, and ignored:

- `unevaluatedProperties`, `unevaluatedItems` (they depend on what the other keywords evaluated); declare
  `additionalProperties` or `items` instead
- `$dynamicRef`, `$recursiveRef`
- `propertyDependencies` (a proposal for a later v1 release)
- keywords that are not of the schema's draft (see [JSON Schema versions](#json-schema-versions))

### Inherent to XML

- Text carries no JSON type: `"5"` and `5` look the same, so a value valid for one member of a union is accepted
  whatever its JSON type.
- A missing array and an empty one are both no element: `minItems` holds only for a required array.
- Remote `$ref`s are not resolved: dereference the schema first, e.g. with
  [json-schema-ref-parser](https://github.com/APIDevTools/json-schema-ref-parser). A recursive `$ref` needs the
  referenced schema without keywords next to the `$ref`.
- `allOf` parts add the properties the object does not have yet; two different definitions of the same property
  are not merged into one (the first wins).
- Types are named after their path or their `$ref`; two that give the same name are an error. Pass `typeName` to
  name them differently.

### Small differences from ajv-formats

`time` and `date-time` accept only `Z` and `±hh:mm` as time zone (ajv also `z`, `±hhmm`, `±hh`) and no leap second;
`hostname` checks the length on the whole name; `uri` checks the scheme, not the whole RFC 3986 grammar.

### libxml2

libxml2 (`xmllint`) mishandles a repeated group inside a repeated group in a pattern (`(/(a|b)*)*` accepts `a/b`).
The generated XSD is correct; the built-in formats avoid such patterns.

## Development

```sh
npm install
npm run check   # biome, tsc, vitest (ajv equivalence and libxml2 validation, no system tools needed)
npm run build
```

Each test document is validated by ajv for the schema's draft (ajv-draft-04, ajv, Ajv2019, Ajv2020) and by the
generated XSD; the verdicts must be the same.

The XSD 1.1 tests run when `XERCES_HOME` points at an unpacked
[Xerces-J 2.12.2 xml-schema-1.1](https://archive.apache.org/dist/xerces/j/binaries/) (and Java is installed), as in CI;
otherwise they are skipped. There is no XSD 1.1 validator for JavaScript: libxml2 (and so xmllint-wasm, libxmljs)
implements XSD 1.0 only, SaxonJS validates no schemas, and Xerces-C has no 1.1; Xerces-J and Saxon-EE are the
implementations.

## License

[Apache-2.0](LICENSE)
