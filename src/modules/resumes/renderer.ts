import {
  parseResumeMarkdown,
  sanitizeLinkHref,
  type InlineNode,
  type ResumeContentBlock,
  type ResumeDocument,
} from './parser'
import {
  normalizeThemeTokens,
  resolveFontStack,
  type ThemeTokens,
} from './themes'

const SAFE_DATA_IMAGE_URI_RE =
  /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeStyleContent(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style')
}

function renderInlineNodes(nodes: InlineNode[], highlightNumbers: boolean): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text':
          return escapeHtml(node.text)
        case 'strong': {
          const cls =
            highlightNumbers && node.isMetricHighlight
              ? ' class="metric-highlight"'
              : ''
          return `<strong${cls}>${escapeHtml(node.text)}</strong>`
        }
        case 'code':
          return `<code class="inline-code">${escapeHtml(node.text)}</code>`
        case 'link':
          return `<a href="${escapeHtml(node.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(node.label)}</a>`
        case 'todo':
          return `<span class="todo-badge">TODO: ${escapeHtml(node.text)}</span>`
      }
    })
    .join('')
}

function renderContentBlock(
  block: ResumeContentBlock,
  highlightNumbers: boolean,
): string {
  switch (block.kind) {
    case 'muted_bg':
      return `<p class="resume-muted-bg">${renderInlineNodes(block.nodes, highlightNumbers)}</p>`
    case 'tech_line':
      return `<p class="resume-tech-line">${renderInlineNodes(block.nodes, highlightNumbers)}</p>`
    case 'paragraph':
      return `<p class="resume-paragraph">${renderInlineNodes(block.nodes, highlightNumbers)}</p>`
    case 'bullets':
      return `<ul class="resume-bullets">${block.items
        .map((item) => `<li>${renderInlineNodes(item, highlightNumbers)}</li>`)
        .join('')}</ul>`
  }
}

export function buildResumeBaseCss(tokens: ThemeTokens): string {
  const fontStack = resolveFontStack(tokens.fontFamily)

  let sectionHeadingCss = `
.resume-page .resume-section-title {
  border-bottom: 1.5px solid ${tokens.primaryColor};
  padding-bottom: 3px;
}`

  if (tokens.sectionHeadingStyle === 'left-bar') {
    sectionHeadingCss = `
.resume-page .resume-section-title {
  border-left: 3.5px solid ${tokens.accentColor};
  padding-left: 8px;
  border-bottom: 1px solid #e5e7eb;
  padding-bottom: 3px;
}`
  } else if (tokens.sectionHeadingStyle === 'pill') {
    sectionHeadingCss = `
.resume-page .resume-section-title {
  display: inline-block;
  background-color: #f3f4f6;
  border-left: 3px solid ${tokens.accentColor};
  padding: 2px 10px 2px 8px;
  border-radius: 3px;
}`
  }

  let bulletCss = `
.resume-page ul.resume-bullets {
  list-style-type: disc;
  padding-left: 16px;
}`

  if (tokens.bulletStyle === 'square') {
    bulletCss = `
.resume-page ul.resume-bullets {
  list-style-type: square;
  padding-left: 16px;
}`
  } else if (tokens.bulletStyle === 'dash') {
    bulletCss = `
.resume-page ul.resume-bullets {
  list-style-type: none;
  padding-left: 14px;
}
.resume-page ul.resume-bullets > li {
  position: relative;
}
.resume-page ul.resume-bullets > li::before {
  content: "–";
  position: absolute;
  left: -12px;
  color: ${tokens.mutedTextColor};
}`
  }

  return `
@page {
  size: A4;
  margin: 0;
}
.resume-page {
  box-sizing: border-box;
  width: 210mm;
  min-height: 297mm;
  padding: ${tokens.pageMarginMm}mm;
  margin: 0 auto;
  background-color: #ffffff;
  color: ${tokens.bodyTextColor};
  font-family: ${fontStack};
  font-size: ${tokens.baseFontSizePx}px;
  line-height: ${tokens.lineHeight};
  font-variant-numeric: tabular-nums;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.resume-page *,
.resume-page *::before,
.resume-page *::after {
  box-sizing: border-box;
}
.resume-page .resume-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
  padding-bottom: 10px;
  border-bottom: 1px solid #e5e7eb;
}
.resume-page .resume-header-main {
  flex: 1;
  min-width: 0;
}
.resume-page .resume-name-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 10px;
}
.resume-page .resume-name {
  margin: 0;
  font-size: 1.75em;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: ${tokens.primaryColor};
  line-height: 1.2;
}
.resume-page .resume-intent {
  font-size: 0.96em;
  font-weight: 600;
  color: ${tokens.accentColor};
}
.resume-page .resume-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 6px;
  font-size: 0.88em;
  color: ${tokens.mutedTextColor};
}
.resume-page .resume-meta a {
  color: ${tokens.accentColor};
  text-decoration: none;
}
.resume-page .resume-photo {
  width: 68px;
  height: 88px;
  object-fit: cover;
  border-radius: 4px;
  border: 1px solid #e5e7eb;
  flex-shrink: 0;
}
.resume-page .resume-section {
  margin-top: 11px;
}
.resume-page .resume-section-title {
  margin: 0 0 7px 0;
  font-size: 1.08em;
  font-weight: 700;
  color: ${tokens.primaryColor};
  letter-spacing: 0.01em;
}
${sectionHeadingCss}
.resume-page .resume-entry {
  margin-bottom: 8px;
}
.resume-page .resume-entry:last-child {
  margin-bottom: 0;
}
.resume-page .resume-entry-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.resume-page .resume-entry-title-group {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.resume-page .resume-entry-title {
  margin: 0;
  font-size: 1.01em;
  font-weight: 700;
  color: ${tokens.primaryColor};
}
.resume-page .resume-entry-subtitle {
  font-size: 0.93em;
  color: ${tokens.mutedTextColor};
  font-weight: 500;
}
.resume-page .resume-entry-period {
  font-size: 0.88em;
  color: ${tokens.mutedTextColor};
  white-space: nowrap;
  flex-shrink: 0;
}
.resume-page .resume-tech-line {
  margin: 2px 0 4px 0;
  font-size: 0.88em;
  color: ${tokens.mutedTextColor};
}
.resume-page .resume-muted-bg {
  margin: 2px 0 4px 0;
  font-size: 0.9em;
  color: ${tokens.mutedTextColor};
}
.resume-page .resume-paragraph {
  margin: 2px 0 4px 0;
}
${bulletCss}
.resume-page ul.resume-bullets {
  margin: 2px 0 4px 0;
}
.resume-page ul.resume-bullets > li {
  margin-bottom: 2.5px;
}
.resume-page strong {
  font-weight: 600;
  color: ${tokens.primaryColor};
}
.resume-page strong.metric-highlight {
  color: ${tokens.accentColor};
  font-weight: 700;
}
.resume-page .inline-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.88em;
  background-color: #f3f4f6;
  padding: 0 3px;
  border-radius: 2px;
}
.resume-page a {
  color: ${tokens.accentColor};
  text-decoration: none;
}
.resume-page .todo-badge {
  display: inline-block;
  border: 1px dashed #d97706;
  background-color: #fffbeb;
  color: #b45309;
  font-size: 0.85em;
  padding: 0 4px;
  border-radius: 3px;
}
@media print {
  html, body {
    margin: 0 !important;
    padding: 0 !important;
    background: #ffffff !important;
  }
  .resume-page {
    box-shadow: none !important;
    margin: 0 !important;
  }
  .resume-page .todo-badge {
    border-color: #9ca3af;
    background: transparent;
    color: #4b5563;
  }
}
`.trim()
}

export interface RenderResumeOptions {
  tokens?: Partial<ThemeTokens> | unknown
  scopedCss?: string | null
  selectedIntent?: string | null
  photoDataUri?: string | null
  title?: string
}

export function renderResumeArticleHtml(
  doc: ResumeDocument,
  tokens: ThemeTokens,
  photoDataUri?: string | null,
): string {
  const metaItems: string[] = []
  if (doc.frontmatter.phone) metaItems.push(`<span>${escapeHtml(doc.frontmatter.phone)}</span>`)
  if (doc.frontmatter.email) {
    const safeMail = sanitizeLinkHref(`mailto:${doc.frontmatter.email}`)
    metaItems.push(
      safeMail
        ? `<a href="${escapeHtml(safeMail)}">${escapeHtml(doc.frontmatter.email)}</a>`
        : `<span>${escapeHtml(doc.frontmatter.email)}</span>`,
    )
  }
  if (doc.frontmatter.location) metaItems.push(`<span>${escapeHtml(doc.frontmatter.location)}</span>`)
  if (doc.frontmatter.github) {
    const rawGithub = doc.frontmatter.github
    const candidate = /^https?:\/\//i.test(rawGithub)
      ? rawGithub
      : `https://${rawGithub.replace(/^\/+/, '')}`
    const safeGithub = sanitizeLinkHref(candidate)
    metaItems.push(
      safeGithub
        ? `<a href="${escapeHtml(safeGithub)}" target="_blank" rel="noopener noreferrer">${escapeHtml(rawGithub)}</a>`
        : `<span>${escapeHtml(rawGithub)}</span>`,
    )
  }
  if (doc.frontmatter.website) {
    const rawSite = doc.frontmatter.website
    const candidate = /^https?:\/\//i.test(rawSite)
      ? rawSite
      : `https://${rawSite.replace(/^\/+/, '')}`
    const safeSite = sanitizeLinkHref(candidate)
    metaItems.push(
      safeSite
        ? `<a href="${escapeHtml(safeSite)}" target="_blank" rel="noopener noreferrer">${escapeHtml(rawSite)}</a>`
        : `<span>${escapeHtml(rawSite)}</span>`,
    )
  }
  if (doc.frontmatter.education) {
    metaItems.push(`<span>${escapeHtml(doc.frontmatter.education)}</span>`)
  }
  if (doc.frontmatter.honors) {
    metaItems.push(`<span>${escapeHtml(doc.frontmatter.honors)}</span>`)
  }

  const validPhoto =
    tokens.showPhoto && photoDataUri && SAFE_DATA_IMAGE_URI_RE.test(photoDataUri)
      ? `<img class="resume-photo" src="${photoDataUri}" alt="Profile photo" />`
      : ''

  const intentHtml = doc.selectedIntent
    ? `<span class="resume-intent">${escapeHtml(doc.selectedIntent)}</span>`
    : ''

  const sectionsHtml = doc.sections
    .map((section) => {
      const titleHtml = section.title
        ? `<h2 class="resume-section-title">${escapeHtml(section.title)}</h2>`
        : ''
      const looseHtml = section.looseBlocks
        .map((block) => renderContentBlock(block, tokens.highlightNumbers))
        .join('')
      const entriesHtml = section.entries
        .map((entry) => {
          const subtitleHtml = entry.subtitle
            ? `<span class="resume-entry-subtitle">${escapeHtml(entry.subtitle)}</span>`
            : ''
          const periodHtml = entry.period
            ? `<span class="resume-entry-period">${escapeHtml(entry.period)}</span>`
            : ''
          const techHtml = entry.techLine
            ? `<p class="resume-tech-line">${renderInlineNodes(entry.techLine, tokens.highlightNumbers)}</p>`
            : ''
          const bodyHtml = entry.children
            .map((child) => renderContentBlock(child, tokens.highlightNumbers))
            .join('')
          return `<div class="resume-entry">
  <div class="resume-entry-head">
    <div class="resume-entry-title-group">
      <h3 class="resume-entry-title">${escapeHtml(entry.title)}</h3>
      ${subtitleHtml}
    </div>
    ${periodHtml}
  </div>
  ${techHtml}
  ${bodyHtml}
</div>`
        })
        .join('')
      return `<section class="resume-section">${titleHtml}${looseHtml}${entriesHtml}</section>`
    })
    .join('')

  return `<article class="resume-page layout-${escapeHtml(tokens.layoutVariant)}">
  <header class="resume-header">
    <div class="resume-header-main">
      <div class="resume-name-row">
        <h1 class="resume-name">${escapeHtml(doc.displayName)}</h1>
        ${intentHtml}
      </div>
      ${metaItems.length > 0 ? `<div class="resume-meta">${metaItems.join('')}</div>` : ''}
    </div>
    ${validPhoto}
  </header>
  ${sectionsHtml}
</article>`
}

export function renderStandaloneResumeHtml(
  markdown: string,
  options: RenderResumeOptions = {},
): {
  html: string
  document: ResumeDocument
  tokens: ThemeTokens
} {
  const tokens = normalizeThemeTokens(options.tokens)
  const doc = parseResumeMarkdown(markdown, {
    selectedIntent: options.selectedIntent,
  })
  const baseCss = buildResumeBaseCss(tokens)
  const safeScopedCss = options.scopedCss ? escapeStyleContent(options.scopedCss) : ''
  const articleHtml = renderResumeArticleHtml(doc, tokens, options.photoDataUri)
  const docTitle = escapeHtml(options.title || doc.displayName || 'Resume')

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none';" />
  <title>${docTitle}</title>
  <style>
html, body {
  margin: 0;
  padding: 0;
  background-color: #f3f4f6;
}
${escapeStyleContent(baseCss)}
${safeScopedCss}
  </style>
</head>
<body>
${articleHtml}
</body>
</html>`

  return { html, document: doc, tokens }
}
