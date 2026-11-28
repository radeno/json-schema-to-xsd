/** An XML element: attributes keep their order, values and text are escaped on output. */
export interface XmlElement {
  readonly name: string
  readonly attributes: readonly (readonly [string, string])[]
  /** child elements and text */
  readonly children: readonly (XmlElement | string)[]
}

export const element = (
  name: string,
  attributes: readonly (readonly [string, string | number | boolean | undefined])[] = [],
  children: readonly (XmlElement | string)[] = [],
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

/** Escapes text content. */
export const escapeText = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/**
 * Serialises elements. Without `indent` everything is on one line; with it, every element starts on its own
 * line, indented by depth, and an element holding only text keeps it on its line.
 */
export const serialize = (
  elements: XmlElement | readonly (XmlElement | string)[],
  indent?: string,
  depth = 0,
): string => {
  const list: readonly (XmlElement | string)[] =
    'name' in elements ? [elements as XmlElement] : (elements as readonly (XmlElement | string)[])
  const pad = indent === undefined ? '' : indent.repeat(depth)
  const newline = indent === undefined ? '' : '\n'
  return list
    .map((el) => {
      if (typeof el === 'string') return escapeText(el)
      const attributes = el.attributes.map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`).join('')
      if (el.children.length === 0) return `${pad}<${el.name}${attributes}/>${newline}`
      if (el.children.every((child) => typeof child === 'string')) {
        return `${pad}<${el.name}${attributes}>${serialize(el.children)}</${el.name}>${newline}`
      }
      return `${pad}<${el.name}${attributes}>${newline}${serialize(el.children, indent, depth + 1)}${pad}</${el.name}>${newline}`
    })
    .join('')
}
