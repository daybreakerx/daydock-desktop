export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'strong'; text: string; isMetricHighlight: boolean }
  | { type: 'code'; text: string }
  | { type: 'link'; label: string; href: string }
  | { type: 'todo'; text: string }

export interface ResumeFrontmatter {
  name?: string
  phone?: string
  email?: string
  github?: string
  website?: string
  location?: string
  education?: string
  honors?: string
  intents: string[]
  extra: Record<string, string>
}

export interface ResumeEntryBlock {
  kind: 'entry'
  title: string
  subtitle?: string
  period?: string
  techLine?: InlineNode[]
  children: ResumeContentBlock[]
}

export type ResumeContentBlock =
  | { kind: 'muted_bg'; nodes: InlineNode[] }
  | { kind: 'tech_line'; nodes: InlineNode[] }
  | { kind: 'bullets'; items: InlineNode[][] }
  | { kind: 'paragraph'; nodes: InlineNode[] }

export interface ResumeSection {
  title: string
  entries: ResumeEntryBlock[]
  looseBlocks: ResumeContentBlock[]
}

export interface ResumeDocument {
  frontmatter: ResumeFrontmatter
  displayName: string
  selectedIntent?: string
  sections: ResumeSection[]
  todoCount: number
}

const SAFE_LINK_PROTOCOL_RE = /^(https?:\/\/|mailto:)/i
const MUTED_BG_RE = /^\S{0,6}背景[:：]/
const TECH_STACK_RE = /^(技术栈|Tech\s*Stack|核心技术|关键词)[:：]/i

// Matches quantitative metric expressions like "35%", "10万+", "3.2倍", "50ms", "2000+ QPS", "Top 5%"
// Explicitly excludes version strings (v2.0, V1.2.3, HTTP/2, ES6) and standalone 4-digit years (1990-2099).
const VERSION_OR_PROTOCOL_RE = /^(?:v\d+(?:\.\d+)+|http\/?\d(?:\.\d)?|es\d{1,4}|c\+\+\d{2}|python\s*\d(?:\.\d+)?|node\.?js\s*\d+|pg\s*\d+|k8s|s3|r2|ec2|web3)$/i
const STANDALONE_YEAR_RE = /^(?:19|20)\d{2}(?:\s*[-–—~]\s*(?:19|20)\d{2}|年)?$/
const METRIC_HIGHLIGHT_RE =
  /(?:^|[^\w./-])\d+(?:[.,]\d+)?(?:\s*(?:%|‰|倍|x|X|\+|万\+?|亿\+?|千\+?|百\+?|k|K|M|G|ms|s|秒|分钟|小时|天|人|台|核|GB|TB|MB|KB|QPS|TPS|RPS|次|篇|项|名|元))(?:\b|$|\s|[，。；、）)])|(?:Top\s*\d+%?|前\s*\d+%?|P9[059]|99\.\d+%)/i

export function isMetricHighlightText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 48) return false
  if (VERSION_OR_PROTOCOL_RE.test(trimmed)) return false
  if (STANDALONE_YEAR_RE.test(trimmed)) return false
  return METRIC_HIGHLIGHT_RE.test(trimmed)
}

export function sanitizeLinkHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  // Reject control chars & whitespace smuggling
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null
  if (!SAFE_LINK_PROTOCOL_RE.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') {
      return null
    }
    return parsed.toString()
  } catch {
    return null
  }
}

export function splitIntentsList(raw: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const part of raw.split(/[,，、;；/|｜]+/)) {
    const cleaned = part.trim()
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    result.push(cleaned.slice(0, 64))
  }
  return result
}

function parseFrontmatterBlock(rawMarkdown: string): {
  frontmatter: ResumeFrontmatter
  body: string
} {
  const normalized = rawMarkdown.replace(/\r\n?/g, '\n')
  const frontmatter: ResumeFrontmatter = {
    intents: [],
    extra: {},
  }

  if (!normalized.startsWith('---\n')) {
    return { frontmatter, body: normalized }
  }

  const endIdx = normalized.indexOf('\n---', 4)
  if (endIdx === -1) {
    return { frontmatter, body: normalized }
  }

  const afterEnd = endIdx + 4
  const nextChar = normalized[afterEnd]
  if (nextChar !== undefined && nextChar !== '\n') {
    return { frontmatter, body: normalized }
  }

  const headerLines = normalized.slice(4, endIdx).split('\n')
  const body = normalized.slice(afterEnd + (nextChar === '\n' ? 1 : 0))

  for (const line of headerLines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const sepIdx = trimmed.search(/[:：]/)
    if (sepIdx <= 0) continue

    const rawKey = trimmed.slice(0, sepIdx).trim().toLowerCase()
    const rawVal = trimmed
      .slice(sepIdx + 1)
      .trim()
      .replace(/^["'](.*)["']$/, '$1')
      .trim()

    if (!rawVal) continue

    switch (rawKey) {
      case 'name':
      case '姓名':
        frontmatter.name = rawVal
        break
      case 'phone':
      case 'tel':
      case '电话':
      case '手机':
        frontmatter.phone = rawVal
        break
      case 'email':
      case 'mail':
      case '邮箱':
        frontmatter.email = rawVal
        break
      case 'github':
        frontmatter.github = rawVal
        break
      case 'website':
      case 'blog':
      case '主页':
      case '网站':
        frontmatter.website = rawVal
        break
      case 'location':
      case 'city':
      case '城市':
      case '地点':
        frontmatter.location = rawVal
        break
      case 'education':
      case '学历':
        frontmatter.education = rawVal
        break
      case 'honors':
      case '荣誉':
        frontmatter.honors = rawVal
        break
      case 'intent':
      case 'intents':
      case '求职意向':
      case '意向':
      case '岗位':
        frontmatter.intents = splitIntentsList(rawVal)
        break
      case 'photo':
      case 'avatar':
        // Ignore raw frontmatter photo URLs for zero external resource leakage.
        break
      default:
        frontmatter.extra[rawKey] = rawVal
        break
    }
  }

  return { frontmatter, body }
}

/**
 * Splits a resume H3 heading into [title, subtitle, period].
 * Prioritizes full-width pipe `｜` and supports `\|` / `\｜` escape sequences.
 */
export function splitHeadingSegments(rawHeading: string): {
  title: string
  subtitle?: string
  period?: string
} {
  const usesFullWidth = /(^|[^\\])｜/.test(rawHeading)
  const delimiter = usesFullWidth ? '｜' : '|'
  const parts: string[] = []
  let current = ''

  for (let i = 0; i < rawHeading.length; i += 1) {
    const ch = rawHeading[i]!
    const next = rawHeading[i + 1]
    if (ch === '\\' && (next === '｜' || next === '|' || next === '\\')) {
      current += next
      i += 1
      continue
    }
    if (ch === delimiter) {
      parts.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  parts.push(current.trim())

  const cleaned = parts.filter((segment) => segment.length > 0)
  if (cleaned.length === 0) {
    return { title: rawHeading.trim() }
  }
  if (cleaned.length === 1) {
    return { title: cleaned[0]! }
  }
  if (cleaned.length === 2) {
    // Heuristic: if second segment looks like a date range (e.g. 2024.06 – 2025.09), treat as period
    const second = cleaned[1]!
    if (/\d{4}(?:[./-]\d{1,2})?/.test(second)) {
      return { title: cleaned[0]!, period: second }
    }
    return { title: cleaned[0]!, subtitle: second }
  }
  return {
    title: cleaned[0]!,
    subtitle: cleaned.slice(1, -1).join(' · '),
    period: cleaned[cleaned.length - 1]!,
  }
}

const INLINE_TOKEN_RE =
  /(\{\{TODO:[^}]*\}\}|\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\))/g

export function parseInlineMarkdown(
  rawText: string,
  todoCounter: { count: number },
): InlineNode[] {
  const nodes: InlineNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null

  INLINE_TOKEN_RE.lastIndex = 0
  while ((match = INLINE_TOKEN_RE.exec(rawText)) !== null) {
    if (match.index > lastIndex) {
      nodes.push({ type: 'text', text: rawText.slice(lastIndex, match.index) })
    }

    const token = match[0]
    if (token.startsWith('{{TODO:') && token.endsWith('}}')) {
      todoCounter.count += 1
      nodes.push({ type: 'todo', text: token.slice(7, -2).trim() || '待补充' })
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const inner = token.slice(2, -2)
      nodes.push({
        type: 'strong',
        text: inner,
        isMetricHighlight: isMetricHighlightText(inner),
      })
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push({ type: 'code', text: token.slice(1, -1) })
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]\n]+)\]\(([^)\n]+)\)$/.exec(token)
      if (linkMatch) {
        const label = linkMatch[1] ?? ''
        const rawHref = linkMatch[2] ?? ''
        const safeHref = sanitizeLinkHref(rawHref)
        if (safeHref) {
          nodes.push({ type: 'link', label, href: safeHref })
        } else {
          // Strip unsafe protocols (javascript:, data:, vbscript:, etc.) down to plain label
          nodes.push({ type: 'text', text: label })
        }
      } else {
        nodes.push({ type: 'text', text: token })
      }
    }

    lastIndex = INLINE_TOKEN_RE.lastIndex
  }

  if (lastIndex < rawText.length) {
    nodes.push({ type: 'text', text: rawText.slice(lastIndex) })
  }

  return nodes
}

export function extractIntentsFromMarkdown(markdown: string): string[] {
  const { frontmatter } = parseFrontmatterBlock(markdown)
  return frontmatter.intents
}

export function parseResumeMarkdown(
  markdown: string,
  options?: { selectedIntent?: string | null },
): ResumeDocument {
  const { frontmatter, body } = parseFrontmatterBlock(markdown)
  const todoCounter = { count: 0 }
  const sections: ResumeSection[] = []

  let displayName = frontmatter.name ?? ''
  let currentSection: ResumeSection | null = null
  let currentEntry: ResumeEntryBlock | null = null
  let pendingBullets: InlineNode[][] = []

  const flushBullets = () => {
    if (pendingBullets.length === 0) return
    const block: ResumeContentBlock = { kind: 'bullets', items: pendingBullets }
    pendingBullets = []
    if (currentEntry) {
      currentEntry.children.push(block)
    } else {
      if (!currentSection) {
        currentSection = { title: '', entries: [], looseBlocks: [] }
        sections.push(currentSection)
      }
      currentSection.looseBlocks.push(block)
    }
  }

  const pushBlock = (block: ResumeContentBlock) => {
    flushBullets()
    if (currentEntry) {
      currentEntry.children.push(block)
    } else {
      if (!currentSection) {
        currentSection = { title: '', entries: [], looseBlocks: [] }
        sections.push(currentSection)
      }
      currentSection.looseBlocks.push(block)
    }
  }

  const lines = body.split('\n')
  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      flushBullets()
      continue
    }

    if (trimmed.startsWith('# ') && !trimmed.startsWith('## ')) {
      flushBullets()
      if (!displayName) {
        displayName = trimmed.slice(2).trim()
      }
      continue
    }

    if (trimmed.startsWith('## ') && !trimmed.startsWith('### ')) {
      flushBullets()
      currentEntry = null
      currentSection = {
        title: trimmed.slice(3).trim(),
        entries: [],
        looseBlocks: [],
      }
      sections.push(currentSection)
      continue
    }

    if (trimmed.startsWith('### ')) {
      flushBullets()
      if (!currentSection) {
        currentSection = { title: '', entries: [], looseBlocks: [] }
        sections.push(currentSection)
      }
      const parsedHeading = splitHeadingSegments(trimmed.slice(4).trim())
      currentEntry = {
        kind: 'entry',
        title: parsedHeading.title,
        subtitle: parsedHeading.subtitle,
        period: parsedHeading.period,
        children: [],
      }
      currentSection.entries.push(currentEntry)
      continue
    }

    const bulletMatch = /^(?:[-*+•])\s+(.+)$/.exec(trimmed)
    if (bulletMatch) {
      pendingBullets.push(parseInlineMarkdown(bulletMatch[1]!, todoCounter))
      continue
    }

    if (TECH_STACK_RE.test(trimmed)) {
      flushBullets()
      const nodes = parseInlineMarkdown(trimmed, todoCounter)
      if (currentEntry && !currentEntry.techLine && currentEntry.children.length === 0) {
        currentEntry.techLine = nodes
      } else {
        pushBlock({ kind: 'tech_line', nodes })
      }
      continue
    }

    if (MUTED_BG_RE.test(trimmed)) {
      pushBlock({
        kind: 'muted_bg',
        nodes: parseInlineMarkdown(trimmed, todoCounter),
      })
      continue
    }

    pushBlock({
      kind: 'paragraph',
      nodes: parseInlineMarkdown(trimmed, todoCounter),
    })
  }

  flushBullets()

  const selectedIntent =
    options?.selectedIntent && options.selectedIntent.trim()
      ? options.selectedIntent.trim()
      : frontmatter.intents[0]

  return {
    frontmatter,
    displayName: displayName || '未命名简历',
    selectedIntent,
    sections,
    todoCount: todoCounter.count,
  }
}

function inlineNodesToPlainText(nodes: InlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text':
        case 'strong':
        case 'code':
          return node.text
        case 'link':
          return `${node.label} (${node.href})`
        case 'todo':
          return `[TODO: ${node.text}]`
      }
    })
    .join('')
}

export function extractPlainTextFromMarkdown(markdown: string): string {
  const doc = parseResumeMarkdown(markdown)
  const lines: string[] = []

  if (doc.displayName) lines.push(doc.displayName)
  const metaParts: string[] = []
  if (doc.frontmatter.intents.length > 0) {
    metaParts.push(`求职意向: ${doc.frontmatter.intents.join(' / ')}`)
  }
  if (doc.frontmatter.phone) metaParts.push(doc.frontmatter.phone)
  if (doc.frontmatter.email) metaParts.push(doc.frontmatter.email)
  if (doc.frontmatter.github) metaParts.push(doc.frontmatter.github)
  if (doc.frontmatter.website) metaParts.push(doc.frontmatter.website)
  if (doc.frontmatter.location) metaParts.push(doc.frontmatter.location)
  if (metaParts.length > 0) lines.push(metaParts.join(' | '))

  for (const section of doc.sections) {
    if (section.title) lines.push(`\n## ${section.title}`)
    for (const block of section.looseBlocks) {
      if (block.kind === 'bullets') {
        for (const item of block.items) {
          lines.push(`- ${inlineNodesToPlainText(item)}`)
        }
      } else {
        lines.push(inlineNodesToPlainText(block.nodes))
      }
    }
    for (const entry of section.entries) {
      const head = [entry.title, entry.subtitle, entry.period].filter(Boolean).join(' | ')
      lines.push(`\n### ${head}`)
      if (entry.techLine) {
        lines.push(inlineNodesToPlainText(entry.techLine))
      }
      for (const child of entry.children) {
        if (child.kind === 'bullets') {
          for (const item of child.items) {
            lines.push(`- ${inlineNodesToPlainText(item)}`)
          }
        } else {
          lines.push(inlineNodesToPlainText(child.nodes))
        }
      }
    }
  }

  return lines.join('\n').trim()
}
