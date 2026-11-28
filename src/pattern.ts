import { type AST, RegExpParser } from '@eslint-community/regexpp'

/** A JSON Schema pattern that cannot be written as an XSD 1.0 pattern. */
export class PatternError extends Error {
  readonly pattern: string

  constructor(pattern: string, reason: string) {
    super(`pattern "${pattern}": ${reason}`)
    this.name = 'PatternError'
    this.pattern = pattern
  }
}

/** Any characters, line breaks included (XSD `.` excludes them). */
const ANY = '[\\s\\S]*'

/** Unicode general categories XSD 1.0 knows for `\p{…}`; JSON Schema long names and scripts have no XSD form. */
const XSD_CATEGORIES = new Set(
  'L Lu Ll Lt Lm Lo M Mn Mc Me N Nd Nl No P Pc Pd Ps Pe Pi Pf Po Z Zs Zl Zp S Sm Sc Sk So C Cc Cf Co Cn'.split(' '),
)

const parser = new RegExpParser({ ecmaVersion: 2025 })

const parse = (pattern: string): AST.Pattern => {
  try {
    return parser.parsePattern(pattern, 0, pattern.length, { unicode: true })
  } catch {
    // patterns written without the u flag in mind (e.g. "\-" outside a class)
    try {
      return parser.parsePattern(pattern, 0, pattern.length, { unicode: false })
    } catch (error) {
      throw new PatternError(pattern, `not a valid regular expression (${(error as Error).message})`)
    }
  }
}

/**
 * The XSD 1.0 form of a JSON Schema (ECMAScript) pattern, with the same meaning.
 *
 * A JSON Schema pattern matches anywhere in the value, an XSD pattern the whole value: a `^`/`$` at the start/end
 * of an alternative is dropped, a missing one becomes "any characters". `\d` and `\w` become their ASCII classes
 * (in XSD they are Unicode-wide), non-capturing and named groups plain groups, lazy quantifiers greedy (the same
 * values match a whole-value pattern), and literals are escaped the XSD way.
 *
 * Throws a `PatternError` for what XSD 1.0 cannot express: lookaround, `\b`, backreferences, `^`/`$` inside the
 * pattern, set operations (v flag), Unicode properties other than general categories.
 */
export const xsdPattern = (pattern: string): string => {
  const unsupported = (what: string): never => {
    throw new PatternError(pattern, `${what} cannot be expressed in an XSD 1.0 pattern`)
  }

  const literal = (code: number, inClass: boolean): string => {
    if (code === 0x0a) return '\\n'
    if (code === 0x0d) return '\\r'
    if (code === 0x09) return '\\t'
    if (code < 0x20 || code === 0xfffe || code === 0xffff || (code >= 0xd800 && code <= 0xdfff)) {
      return unsupported(`the character U+${code.toString(16).toUpperCase().padStart(4, '0')} (not allowed in XML)`)
    }
    const char = String.fromCodePoint(code)
    const special = inClass ? '\\[]-^' : '\\|.?*+(){}[]^'
    return special.includes(char) ? `\\${char}` : char
  }

  const characterSet = (set: AST.CharacterSet, inClass: boolean): string => {
    switch (set.kind) {
      case 'any':
        return '.'
      case 'digit':
        if (!set.negate) return inClass ? '0-9' : '[0-9]'
        return inClass ? unsupported('\\D inside a character class') : '[^0-9]'
      case 'word':
        if (!set.negate) return inClass ? 'A-Za-z0-9_' : '[A-Za-z0-9_]'
        return inClass ? unsupported('\\W inside a character class') : '[^A-Za-z0-9_]'
      case 'space':
        return set.negate ? '\\S' : '\\s'
      case 'property': {
        const name = set.key === 'General_Category' && set.value ? set.value : set.value === null ? set.key : ''
        if (!XSD_CATEGORIES.has(name)) return unsupported(`\\p{${set.value ? `${set.key}=${set.value}` : set.key}}`)
        return `\\${set.negate ? 'P' : 'p'}{${name}}`
      }
    }
  }

  const classElement = (el: AST.CharacterClassElement): string => {
    switch (el.type) {
      case 'Character':
        return literal(el.value, true)
      case 'CharacterClassRange':
        return `${literal(el.min.value, true)}-${literal(el.max.value, true)}`
      case 'CharacterSet':
        return characterSet(el, true)
      default:
        return unsupported('a set operation (v flag)')
    }
  }

  const quantifier = ({ min, max }: AST.Quantifier): string => {
    if (min === 0 && max === Number.POSITIVE_INFINITY) return '*'
    if (min === 1 && max === Number.POSITIVE_INFINITY) return '+'
    if (min === 0 && max === 1) return '?'
    if (min === max) return `{${min}}`
    return max === Number.POSITIVE_INFINITY ? `{${min},}` : `{${min},${max}}`
  }

  const alternatives = (list: readonly AST.Alternative[]): string =>
    list.map((alternative) => alternative.elements.map(element).join('')).join('|')

  const element = (el: AST.Element | AST.QuantifiableElement): string => {
    switch (el.type) {
      case 'Assertion':
        if (el.kind === 'start' || el.kind === 'end') return unsupported('^ or $ inside the pattern')
        if (el.kind === 'word') return unsupported('\\b')
        return unsupported(`a ${el.kind}`)
      case 'Group':
        if (el.modifiers) return unsupported('a modifier group')
        return `(${alternatives(el.alternatives)})`
      case 'CapturingGroup':
        return `(${alternatives(el.alternatives)})`
      case 'Quantifier':
        // laziness does not change which whole values match
        return `${element(el.element)}${quantifier(el)}`
      case 'CharacterClass':
        if (el.unicodeSets) return unsupported('a set operation (v flag)')
        return `[${el.negate ? '^' : ''}${el.elements.map(classElement).join('')}]`
      case 'CharacterSet':
        return characterSet(el, false)
      case 'Character':
        return literal(el.value, false)
      case 'Backreference':
        return unsupported('a backreference')
      default:
        return unsupported(`"${el.raw}"`)
    }
  }

  const ast = parse(pattern)
  return ast.alternatives
    .map((alternative) => {
      const elements = [...alternative.elements]
      const first = elements[0]
      const anchoredStart = first?.type === 'Assertion' && first.kind === 'start'
      if (anchoredStart) elements.shift()
      const last = elements.at(-1)
      const anchoredEnd = last?.type === 'Assertion' && last.kind === 'end'
      if (anchoredEnd) elements.pop()
      const body = elements.map(element).join('')
      if (!anchoredStart && !anchoredEnd && body === '') return ANY
      return `${anchoredStart ? '' : ANY}${body}${anchoredEnd ? '' : ANY}`
    })
    .join('|')
}
