# json-schema-to-xsd

Convert a JSON Schema into an XML Schema (XSD 1.0), so that the same document can be validated as JSON and as
XML. Types, formats and restrictions become XSD types and facets; nothing that XSD can check is silently dropped.

- No runtime dependencies, ESM, Node.js 24+
- JSON Schema drafts 4, 6, 7, 2019-09 and 2020-12, plus OpenAPI 3.0 `nullable`
- Output checked with `xmllint` in the test suite: it compiles, accepts valid documents and rejects each
  violated restriction

```sh
npm install @radeno/json-schema-to-xsd
```

## Usage

```ts
import { jsonSchemaToXsd } from '@radeno/json-schema-to-xsd'

const xsd = jsonSchemaToXsd(
  {
    type: 'object',
    required: ['nights'],
    properties: {
      nights: { type: 'integer', minimum: 0, title: 'Number of nights' },
      arrival: { type: ['string', 'null'], format: 'date' },
    },
  },
  { rootElement: 'booking', targetNamespace: 'urn:example:booking' },
)
```

```xml
<?xml version="1.0" encoding="UTF-8"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:example:booking" xmlns="urn:example:booking" elementFormDefault="qualified">
  <xs:element name="booking" type="RootType"/>
  <xs:simpleType name="NightsType">
    <xs:restriction base="xs:integer">
      <xs:minInclusive value="0"/>
    </xs:restriction>
  </xs:simpleType>
  <xs:complexType name="RootType">
    <xs:sequence>
      <xs:element name="nights" type="NightsType" minOccurs="1" maxOccurs="1"/>
      <xs:element name="arrival" type="xs:date" minOccurs="0" maxOccurs="1" nillable="true"/>
    </xs:sequence>
  </xs:complexType>
</xs:schema>
```

### Embedding into your own schema

`toModel` normalises the JSON Schema into a tree of elements; `toXsdTypes` returns only the type definitions (on
one line, the root type last), ready to be placed into an `xs:schema` of your own, for example one with a fixed
envelope around the document.

```ts
import { toModel, toXsdTypes } from '@radeno/json-schema-to-xsd'

const model = toModel(schema, { elementName: (key) => key.charAt(0).toUpperCase() + key.slice(1) })
const types = toXsdTypes(model, {
  rootTypeName: 'BodyType',
  formats: {
    email: 'EmailType', // a simple type of yours, derived from xs:string: facets still apply
    file: { type: 'AttachmentType' }, // a complex type of yours: no facets are added
  },
})
```

The model is also what you would build other outputs from (stylesheets, sample data): every decision about a
property (object or value, type, format, occurrence, nil, restrictions, choices with their titles) is made there
once.

## Mapping

| JSON Schema                                                  | XSD                                                                                            |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `object`                                                     | `xs:complexType` with an `xs:sequence` in property order                                       |
| `string`, `number`, `integer`, `boolean`                     | `xs:string`, `xs:decimal`, `xs:integer`, `xs:boolean`                                          |
| `format`: `date`, `time`, `date-time`, `uri`                 | `xs:date`, `xs:time`, `xs:dateTime`, `xs:anyURI`; others via the `formats` option              |
| `array`                                                      | the item element with `maxOccurs="unbounded"`; `minItems`/`maxItems` → `minOccurs`/`maxOccurs` |
| `required`                                                   | `minOccurs="1"`                                                                                |
| `type: [T, "null"]`, `nullable: true`                        | `nillable="true"`                                                                              |
| `enum`, `const`, `oneOf` of `const`s                         | `xs:enumeration` (on `xs:boolean`, which allows none: `xs:pattern` `true\|1`)                  |
| `pattern`                                                    | `xs:pattern` without `^`/`$` (an XSD pattern always matches the whole value)                   |
| `minLength`, `maxLength`                                     | `xs:minLength`, `xs:maxLength`                                                                 |
| `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum` | `xs:minInclusive`, `xs:maxInclusive`, `xs:minExclusive`, `xs:maxExclusive`                     |
| `multipleOf` 0.1, 0.01, …                                    | `xs:fractionDigits`                                                                            |
| `allOf`, `anyOf`, `oneOf`, `if`/`then`/`else`                | their properties join the sequence after the object's own                                      |
| local `$ref` (`#/$defs/…`, `#/definitions/…`)                | resolved                                                                                       |

Facets are only added where XSD allows them: no length on a date, nothing on a complex type.

### Write patterns as `^…$`

JSON Schema validators search for a pattern anywhere in the value, XSD matches the whole value. Anchor patterns at
both ends so that both mean the same; the anchors are removed for the XSD.

## Limits

XSD 1.0 cannot express everything JSON Schema can:

- **Conditional and alternative requirements** (`required` inside `if`/`then`, `oneOf`, `anyOf`) make the element
  optional in the XSD; the JSON Schema validator still checks them.
- Not translated: `uniqueItems`, `not`, `dependentRequired`, `dependentSchemas`, `contains`, `patternProperties`,
  `propertyNames`, `additionalProperties` (the sequence is closed anyway), `multipleOf` other than powers of ten.
- **Recursive** and **remote** `$ref`s are refused with an error.
- Types are named after their path (`PersonAddressType`); two paths giving the same name are an error. Pass
  `typeName` to name them differently.

## Development

```sh
npm install
npm run check   # biome, tsc, vitest (the xmllint tests need libxml2's xmllint)
npm run build
```

## License

[Apache-2.0](LICENSE)
