import * as csstree from 'css-tree'
import { AppError } from '../../lib/errors'

const MAX_SCOPED_CSS_LENGTH = 16_000

const ALLOWED_ATRULES = new Set(['media', 'supports'])

/**
 * Strict allowlist of safe CSS properties for resume layout & typography.
 * Intentionally excludes every URL-capable or exfiltration-capable property
 * (background, background-image, mask*, cursor, filter, clip-path, content,
 *  border-image*, list-style-image, behavior, -moz-binding, shape-outside, etc.).
 */
const ALLOWED_PROPERTIES = new Set([
  // Typography
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'font-variant-numeric',
  'line-height',
  'letter-spacing',
  'word-spacing',
  'text-align',
  'text-decoration',
  'text-decoration-color',
  'text-decoration-style',
  'text-decoration-thickness',
  'text-underline-offset',
  'text-transform',
  'text-indent',
  'white-space',
  'word-break',
  'overflow-wrap',
  // Box & spacing
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'width',
  'min-width',
  'max-width',
  'height',
  'min-height',
  'max-height',
  'box-sizing',
  // Visual styling (no URL-accepting properties)
  'background-color',
  'opacity',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-width',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'border-style',
  'border-top-style',
  'border-right-style',
  'border-bottom-style',
  'border-left-style',
  'border-color',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'border-radius',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-left-radius',
  'border-bottom-right-radius',
  'box-shadow',
  // Layout & lists
  'display',
  'flex',
  'flex-direction',
  'flex-wrap',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'align-items',
  'align-self',
  'justify-content',
  'gap',
  'row-gap',
  'column-gap',
  'grid-template-columns',
  'grid-template-rows',
  'list-style-type',
  'list-style-position',
  'vertical-align',
  'break-inside',
  'page-break-inside',
])

const ALLOWED_FUNCTIONS = new Set([
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'calc',
  'min',
  'max',
  'clamp',
  'repeat',
  'minmax',
])

const DANGEROUS_RAW_PATTERN =
  /(?:url\s*\(|image\s*\(|image-set\s*\(|expression\s*\(|@import|@font-face|javascript:|vbscript:|data:|https?:|\/\/|<\/?style)/i

function validateAndScopeSelector(selectorNode: csstree.Selector): void {
  const children = selectorNode.children.toArray()
  if (children.length === 0) {
    throw new AppError(400, 'UNSAFE_SCOPED_CSS', 'Empty CSS selector is not allowed')
  }

  // Reject any Raw nodes inside selector
  for (const part of children) {
    if (part.type === 'Raw') {
      throw new AppError(400, 'UNSAFE_SCOPED_CSS', 'Raw CSS selectors are not allowed')
    }
  }

  const first = children[0]!

  // Rewrite bare html/body/:root to .resume-page
  if (
    (first.type === 'TypeSelector' &&
      (first.name.toLowerCase() === 'html' || first.name.toLowerCase() === 'body')) ||
    (first.type === 'PseudoClassSelector' && first.name.toLowerCase() === 'root')
  ) {
    selectorNode.children.shift()
    selectorNode.children.prependData({
      type: 'ClassSelector',
      name: 'resume-page',
    })
  } else if (first.type === 'ClassSelector' && first.name === 'resume-page') {
    // Already starts with .resume-page — verify no sibling combinator (+ / ~) escapes scope
    const updatedChildren = selectorNode.children.toArray()
    for (let i = 1; i < updatedChildren.length; i += 1) {
      const part = updatedChildren[i]!
      if (part.type === 'Combinator') {
        const comb = part.name.trim()
        if (comb === '+' || comb === '~') {
          throw new AppError(
            400,
            'UNSAFE_SCOPED_CSS',
            'Sibling combinators (+ / ~) on .resume-page are forbidden as they can escape scope',
          )
        }
        // Once we enter a descendant/child combinator inside .resume-page, inner combinators stay inside .resume-page
        break
      }
    }
    return
  } else {
    selectorNode.children.prependData({
      type: 'Combinator',
      name: ' ',
    })
    selectorNode.children.prependData({
      type: 'ClassSelector',
      name: 'resume-page',
    })
  }

  // Re-check rewritten selector for top-level sibling escape (e.g. "body + *")
  const finalChildren = selectorNode.children.toArray()
  for (let i = 1; i < finalChildren.length; i += 1) {
    const part = finalChildren[i]!
    if (part.type === 'Combinator') {
      const comb = part.name.trim()
      if (comb === '+' || comb === '~') {
        throw new AppError(
          400,
          'UNSAFE_SCOPED_CSS',
          'Sibling combinators (+ / ~) cannot escape .resume-page scope',
        )
      }
      break
    }
  }
}

export interface SanitizedScopedCssResult {
  css: string
  ruleCount: number
}

/**
 * AST-parses user-supplied Scoped CSS using css-tree, enforces strict security allowlists:
 * - Rejects CSS backslash escapes (\75rl), custom properties (--*), Raw AST nodes, nested Rules
 * - Allows only safe layout/typography properties and safe color/math functions
 * - Zero url() / image() / image-set() / @import / @font-face / external resource references
 * - Enforces strict .resume-page scoping with no sibling-combinator scope escape
 * - Re-serializes cleanly from the validated AST
 */
export function sanitizeAndScopeCss(rawCss: string): SanitizedScopedCssResult {
  const trimmed = rawCss.trim()
  if (!trimmed) {
    return { css: '', ruleCount: 0 }
  }

  if (trimmed.length > MAX_SCOPED_CSS_LENGTH) {
    throw new AppError(
      400,
      'SCOPED_CSS_TOO_LARGE',
      `Scoped CSS must be at most ${MAX_SCOPED_CSS_LENGTH} characters`,
    )
  }

  // Reject CSS backslash escapes upfront so encoded identifiers/URLs (\75rl, \68ttps) can never bypass AST checks
  if (trimmed.includes('\\')) {
    throw new AppError(
      400,
      'UNSAFE_SCOPED_CSS',
      'CSS backslash escape sequences are not allowed in resume themes',
    )
  }

  if (DANGEROUS_RAW_PATTERN.test(trimmed)) {
    throw new AppError(
      400,
      'UNSAFE_SCOPED_CSS',
      'External URLs, @import, @font-face, and unsafe CSS constructs are prohibited',
    )
  }

  let ast: csstree.CssNode
  try {
    ast = csstree.parse(trimmed, {
      context: 'stylesheet',
      parseAtrulePrelude: true,
      parseRulePrelude: true,
      parseValue: true,
      onParseError(err) {
        throw new Error(err.formattedMessage || err.message)
      },
    })
  } catch (err) {
    throw new AppError(
      400,
      'INVALID_SCOPED_CSS',
      `Scoped CSS syntax error: ${err instanceof Error ? err.message : 'invalid CSS'}`,
    )
  }

  let ruleCount = 0
  let ruleDepth = 0

  csstree.walk(ast, {
    enter(node: csstree.CssNode) {
      if (node.type === 'Raw') {
        throw new AppError(
          400,
          'UNSAFE_SCOPED_CSS',
          'Unparsed raw CSS nodes are not allowed in resume themes',
        )
      }

      if (node.type === 'Atrule') {
        const name = node.name.toLowerCase()
        if (!ALLOWED_ATRULES.has(name)) {
          throw new AppError(
            400,
            'UNSAFE_SCOPED_CSS',
            `CSS at-rule "@${node.name}" is not allowed in resume themes`,
          )
        }
        if (node.prelude) {
          const preludeText = csstree.generate(node.prelude)
          if (DANGEROUS_RAW_PATTERN.test(preludeText)) {
            throw new AppError(
              400,
              'UNSAFE_SCOPED_CSS',
              `Unsafe at-rule prelude in "@${node.name}"`,
            )
          }
        }
        return
      }

      if (node.type === 'Url') {
        throw new AppError(
          400,
          'UNSAFE_SCOPED_CSS',
          'CSS url() references are strictly prohibited in resume themes',
        )
      }

      if (node.type === 'Function') {
        const fnName = node.name.toLowerCase()
        if (!ALLOWED_FUNCTIONS.has(fnName)) {
          throw new AppError(
            400,
            'UNSAFE_SCOPED_CSS',
            `CSS function "${node.name}()" is not allowed in resume themes`,
          )
        }
        return
      }

      if (node.type === 'Declaration') {
        const prop = node.property.toLowerCase()
        if (prop.startsWith('--') || !ALLOWED_PROPERTIES.has(prop)) {
          throw new AppError(
            400,
            'UNSAFE_SCOPED_CSS',
            `CSS property "${node.property}" is not allowed in resume themes`,
          )
        }
        if (node.value.type === 'Raw') {
          throw new AppError(
            400,
            'UNSAFE_SCOPED_CSS',
            `Unparsed raw CSS value is not allowed in "${node.property}"`,
          )
        }
        const serializedVal = csstree.generate(node.value)
        if (DANGEROUS_RAW_PATTERN.test(serializedVal)) {
          throw new AppError(
            400,
            'UNSAFE_SCOPED_CSS',
            `Unsafe value detected in CSS property "${node.property}"`,
          )
        }
        return
      }

      if (node.type === 'Rule') {
        if (ruleDepth > 0) {
          throw new AppError(
            400,
            'UNSAFE_SCOPED_CSS',
            'Nested CSS rules are not allowed in resume themes',
          )
        }
        ruleDepth += 1
        ruleCount += 1
        if (node.prelude.type !== 'SelectorList') {
          throw new AppError(400, 'UNSAFE_SCOPED_CSS', 'Unsupported CSS rule prelude')
        }
        node.prelude.children.forEach((selectorNode: csstree.CssNode) => {
          if (selectorNode.type !== 'Selector') {
            throw new AppError(400, 'UNSAFE_SCOPED_CSS', 'Unsupported CSS selector node')
          }
          validateAndScopeSelector(selectorNode)
        })
      }
    },
    leave(node: csstree.CssNode) {
      if (node.type === 'Rule') {
        ruleDepth = Math.max(0, ruleDepth - 1)
      }
    },
  })

  const serialized = csstree.generate(ast)
  if (serialized.includes('\\') || DANGEROUS_RAW_PATTERN.test(serialized)) {
    throw new AppError(
      400,
      'UNSAFE_SCOPED_CSS',
      'Serialized CSS failed final security verification',
    )
  }

  return {
    css: serialized,
    ruleCount,
  }
}
