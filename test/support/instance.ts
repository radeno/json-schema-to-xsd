import { escapeText, type Model, type ModelNode, type ObjectNode, type ValueType } from '../../src/index.ts'

/**
 * A JSON document as the XML the XSD describes: elements in model order, arrays as repeated elements, null as
 * xsi:nil. XML text carries no type, so a value of the wrong JSON type is written as an element nothing allows
 * (what a typed XML producer would refuse to write); likewise a property the model does not know.
 */
export const toXml = (model: Model, value: unknown, root = 'root', namespace = 'urn:test'): string =>
  `<${root} xmlns="${namespace}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${objectContent(model.children, value, new Map())}</${root}>`

const INVALID = '<unexpected/>'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const objectContent = (children: readonly ModelNode[], value: unknown, refs: Map<string, ObjectNode>): string => {
  if (!isObject(value)) return INVALID
  const known = new Set(children.map((child) => child.key))
  const unknown = Object.keys(value).some((key) => !known.has(key))
  return (
    children
      .map((child) => (value[child.key] === undefined ? '' : occurrences(child, value[child.key], refs)))
      .join('') + (unknown ? INVALID : '')
  )
}

const occurrences = (node: ModelNode, value: unknown, refs: Map<string, ObjectNode>): string => {
  if (!node.array) return one(node, value, refs)
  return Array.isArray(value) ? value.map((item) => one(node, item, refs)).join('') : INVALID
}

const fits = (value: unknown, types: readonly ValueType[]): boolean =>
  types.some((type) =>
    type === 'string'
      ? typeof value === 'string'
      : type === 'boolean'
        ? typeof value === 'boolean'
        : type === 'integer'
          ? typeof value === 'number' && Number.isInteger(value)
          : typeof value === 'number',
  )

const one = (node: ModelNode, value: unknown, refs: Map<string, ObjectNode>): string => {
  const open = `<${node.name}>`
  const close = `</${node.name}>`
  if (value === null) return `<${node.name} xsi:nil="true"/>`
  switch (node.kind) {
    case 'value':
      return fits(value, node.types) ? `${open}${escapeText(String(value))}${close}` : `${open}${INVALID}${close}`
    case 'any':
      return `${open}${anyContent(value)}${close}`
    case 'ref': {
      const target = refs.get(node.ref)
      if (!target) throw new Error(`no ancestor for ${node.ref}`)
      return one({ ...target, name: node.name }, value, refs)
    }
    case 'object': {
      const scope = node.ref === undefined ? refs : new Map(refs).set(node.ref, node)
      const [only] = node.children
      // an item of an array that is itself an array
      if (Array.isArray(value) && node.children.length === 1 && only?.array && only.key === 'item') {
        return `${open}${occurrences(only, value, scope)}${close}`
      }
      return `${open}${objectContent(node.children, value, scope)}${close}`
    }
  }
}

const anyContent = (value: unknown): string => {
  if (Array.isArray(value)) return value.map((item) => `<item>${anyContent(item)}</item>`).join('')
  if (isObject(value))
    return Object.entries(value)
      .map(([key, item]) => `<${key}>${anyContent(item)}</${key}>`)
      .join('')
  return value === null ? '' : escapeText(String(value))
}
