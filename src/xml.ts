/** An XML element: attributes keep their order, values are escaped on output. */
export interface XmlElement {
  readonly name: string
  readonly attributes: readonly (readonly [string, string])[]
  readonly children: readonly XmlElement[]
}

export const element = (
  name: string,
  attributes: readonly (readonly [string, string | number | boolean | undefined])[] = [],
  children: readonly XmlElement[] = [],
): XmlElement => ({
  name,
  attributes: attributes
    .filter((entry): entry is readonly [string, string | number | boolean] => entry[1] !== undefined)
    .map(([key, value]) => [key, String(value)] as const),
  children,
})

/** Escapes a value for a double-quoted XML attribute. */
export const escapeAttribute = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

/**
 * Serialises elements. Without `indent` everything is on one line; with it, every element starts on its own
 * line, indented by depth.
 */
export const serialize = (elements: XmlElement | readonly XmlElement[], indent?: string, depth = 0): string => {
  const list: readonly XmlElement[] =
    'name' in elements ? [elements as XmlElement] : (elements as readonly XmlElement[])
  return list
    .map((el) => {
      const pad = indent === undefined ? '' : indent.repeat(depth)
      const newline = indent === undefined ? '' : '\n'
      const attributes = el.attributes.map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`).join('')
      if (el.children.length === 0) return `${pad}<${el.name}${attributes}/>${newline}`
      return `${pad}<${el.name}${attributes}>${newline}${serialize(el.children, indent, depth + 1)}${pad}</${el.name}>${newline}`
    })
    .join('')
}
