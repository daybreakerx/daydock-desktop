'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Eye, Layers } from 'lucide-react'
import {
  parseResumeMarkdown,
  sanitizeLinkHref,
  type InlineNode,
  type ResumeContentBlock,
} from '@daydock/core/modules/resumes/parser'
import { renderStandaloneResumeHtml } from '@daydock/core/modules/resumes/renderer'
import {
  normalizeThemeTokens,
  resolveFontStack,
  type ThemeTokens,
} from '@daydock/core/modules/resumes/themes'

// Standard CSS reference pixel dimensions for A4 at 96 DPI: 210mm x 297mm
const A4_WIDTH_PX = 793.7
const A4_HEIGHT_PX = 1122.5

interface ResumePaperPreviewProps {
  markdown: string
  tokens: ThemeTokens
  scopedCss?: string | null
  selectedIntent?: string | null
  photoUrl?: string | null
  title?: string
}

function renderReactInlineNodes(
  nodes: InlineNode[],
  highlightNumbers: boolean,
  primaryColor: string,
  accentColor: string,
) {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text':
        return <span key={index}>{node.text}</span>
      case 'strong':
        return (
          <strong
            key={index}
            style={{
              fontWeight: highlightNumbers && node.isMetricHighlight ? 700 : 600,
              color:
                highlightNumbers && node.isMetricHighlight
                  ? accentColor
                  : primaryColor,
            }}
          >
            {node.text}
          </strong>
        )
      case 'code':
        return (
          <code
            key={index}
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              fontSize: '0.88em',
              backgroundColor: '#f3f4f6',
              padding: '0 3px',
              borderRadius: '2px',
            }}
          >
            {node.text}
          </code>
        )
      case 'link':
        return (
          <a
            key={index}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: accentColor, textDecoration: 'none' }}
          >
            {node.label}
          </a>
        )
      case 'todo':
        return (
          <span
            key={index}
            style={{
              display: 'inline-block',
              border: '1px dashed #d97706',
              backgroundColor: '#fffbeb',
              color: '#b45309',
              fontSize: '0.85em',
              padding: '0 4px',
              borderRadius: '3px',
            }}
          >
            TODO: {node.text}
          </span>
        )
    }
  })
}

function renderReactBlock(
  block: ResumeContentBlock,
  key: string,
  tokens: ThemeTokens,
) {
  switch (block.kind) {
    case 'muted_bg':
      return (
        <p
          key={key}
          style={{
            margin: '2px 0 4px 0',
            fontSize: '0.9em',
            color: tokens.mutedTextColor,
          }}
        >
          {renderReactInlineNodes(
            block.nodes,
            tokens.highlightNumbers,
            tokens.primaryColor,
            tokens.accentColor,
          )}
        </p>
      )
    case 'tech_line':
      return (
        <p
          key={key}
          style={{
            margin: '2px 0 4px 0',
            fontSize: '0.88em',
            color: tokens.mutedTextColor,
          }}
        >
          {renderReactInlineNodes(
            block.nodes,
            tokens.highlightNumbers,
            tokens.primaryColor,
            tokens.accentColor,
          )}
        </p>
      )
    case 'paragraph':
      return (
        <p key={key} style={{ margin: '2px 0 4px 0' }}>
          {renderReactInlineNodes(
            block.nodes,
            tokens.highlightNumbers,
            tokens.primaryColor,
            tokens.accentColor,
          )}
        </p>
      )
    case 'bullets': {
      const listStyleType =
        tokens.bulletStyle === 'dash'
          ? 'none'
          : tokens.bulletStyle === 'square'
            ? 'square'
            : 'disc'
      return (
        <ul
          key={key}
          style={{
            margin: '2px 0 4px 0',
            paddingLeft: tokens.bulletStyle === 'dash' ? '14px' : '16px',
            listStyleType,
          }}
        >
          {block.items.map((item, idx) => (
            <li
              key={idx}
              style={{
                marginBottom: '2.5px',
                position: tokens.bulletStyle === 'dash' ? 'relative' : undefined,
              }}
            >
              {tokens.bulletStyle === 'dash' && (
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: '-12px',
                    color: tokens.mutedTextColor,
                  }}
                >
                  –
                </span>
              )}
              {renderReactInlineNodes(
                item,
                tokens.highlightNumbers,
                tokens.primaryColor,
                tokens.accentColor,
              )}
            </li>
          ))}
        </ul>
      )
    }
  }
}

export function ResumePaperPreview({
  markdown,
  tokens: rawTokens,
  scopedCss,
  selectedIntent,
  photoUrl,
  title,
}: ResumePaperPreviewProps) {
  const tokens = useMemo(() => normalizeThemeTokens(rawTokens), [rawTokens])
  const doc = useMemo(
    () => parseResumeMarkdown(markdown, { selectedIntent }),
    [markdown, selectedIntent],
  )
  const [previewMode, setPreviewMode] = useState<'live' | 'sandbox'>('live')
  const [measuredHeightPx, setMeasuredHeightPx] = useState<number>(0)
  const [scale, setScale] = useState<number>(0.85)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const updateScale = () => {
      const available = Math.max(container.clientWidth - 24, 320)
      setScale(Math.min(1, available / A4_WIDTH_PX))
    }
    updateScale()
    const observer = new ResizeObserver(updateScale)
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const contentEl = contentRef.current
    if (!contentEl) return
    const updateHeight = () => {
      setMeasuredHeightPx(contentEl.scrollHeight)
    }
    updateHeight()
    const observer = new ResizeObserver(updateHeight)
    observer.observe(contentEl)
    return () => observer.disconnect()
  }, [doc, tokens, previewMode])

  const occupancyPct =
    measuredHeightPx > 0 ? Math.round((measuredHeightPx / A4_HEIGHT_PX) * 100) : 0
  const isOverflow = measuredHeightPx > A4_HEIGHT_PX + 2

  const sandboxHtml = useMemo(() => {
    if (previewMode !== 'sandbox') return ''
    return renderStandaloneResumeHtml(markdown, {
      tokens,
      scopedCss,
      selectedIntent,
      title,
    }).html
  }, [previewMode, markdown, tokens, scopedCss, selectedIntent, title])

  const sectionHeadingStyle: React.CSSProperties =
    tokens.sectionHeadingStyle === 'left-bar'
      ? {
          borderLeft: `3.5px solid ${tokens.accentColor}`,
          paddingLeft: '8px',
          borderBottom: '1px solid #e5e7eb',
          paddingBottom: '3px',
        }
      : tokens.sectionHeadingStyle === 'pill'
        ? {
            display: 'inline-block',
            backgroundColor: '#f3f4f6',
            borderLeft: `3px solid ${tokens.accentColor}`,
            padding: '2px 10px 2px 8px',
            borderRadius: '3px',
          }
        : {
            borderBottom: `1.5px solid ${tokens.primaryColor}`,
            paddingBottom: '3px',
          }

  const emailHref = doc.frontmatter.email
    ? sanitizeLinkHref(`mailto:${doc.frontmatter.email}`)
    : null
  const githubHref = doc.frontmatter.github
    ? sanitizeLinkHref(
        /^https?:\/\//i.test(doc.frontmatter.github)
          ? doc.frontmatter.github
          : `https://${doc.frontmatter.github.replace(/^\/+/, '')}`,
      )
    : null
  const websiteHref = doc.frontmatter.website
    ? sanitizeLinkHref(
        /^https?:\/\//i.test(doc.frontmatter.website)
          ? doc.frontmatter.website
          : `https://${doc.frontmatter.website.replace(/^\/+/, '')}`,
      )
    : null

  return (
    <div className="flex h-full flex-col gap-3">
      {/* Status & Mode Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          {isOverflow ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--danger)] tabular-nums">
              <AlertTriangle className="h-3.5 w-3.5" />
              超出 A4 单页（约 {occupancyPct}%），建议收紧字号、行距或页边距
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--success)] tabular-nums">
              <CheckCircle2 className="h-3.5 w-3.5" />
              A4 单页占用估算：{occupancyPct > 0 ? `${occupancyPct}%` : '计算中…'}
            </span>
          )}

          {doc.todoCount > 0 && (
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300 tabular-nums">
              尚有 {doc.todoCount} 处 TODO 待补充
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-subtle)] p-0.5">
          <button
            type="button"
            onClick={() => setPreviewMode('live')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
              previewMode === 'live'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Eye className="h-3 w-3" /> 实时画布
          </button>
          <button
            type="button"
            onClick={() => setPreviewMode('sandbox')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
              previewMode === 'sandbox'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Layers className="h-3 w-3" /> 沙箱导出视图{scopedCss ? '（含 CSS）' : ''}
          </button>
        </div>
      </div>

      {/* Paper Canvas Area */}
      <div
        ref={containerRef}
        className="relative flex-1 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3"
      >
        {previewMode === 'sandbox' ? (
          <div
            className="mx-auto flex justify-center"
            style={{
              height: `${Math.round(A4_HEIGHT_PX * scale) + 16}px`,
            }}
          >
            <iframe
              title="简历安全沙箱预览"
              sandbox=""
              srcDoc={sandboxHtml}
              className="resume-paper rounded shadow-md"
              style={{
                width: `${A4_WIDTH_PX}px`,
                height: `${A4_HEIGHT_PX}px`,
                border: '1px solid #e5e7eb',
                transform: `scale(${scale})`,
                transformOrigin: 'top center',
              }}
            />
          </div>
        ) : (
          <div
            className="mx-auto flex justify-center"
            style={{
              height: `${Math.max(measuredHeightPx, A4_HEIGHT_PX) * scale + 16}px`,
            }}
          >
            <div
              className="relative"
              style={{
                width: `${A4_WIDTH_PX}px`,
                transform: `scale(${scale})`,
                transformOrigin: 'top center',
              }}
            >
              <article
                ref={contentRef}
                className="resume-paper resume-page relative rounded shadow-md"
                style={{
                  width: `${A4_WIDTH_PX}px`,
                  minHeight: `${A4_HEIGHT_PX}px`,
                  padding: `${tokens.pageMarginMm}mm`,
                  color: tokens.bodyTextColor,
                  fontFamily: resolveFontStack(tokens.fontFamily),
                  fontSize: `${tokens.baseFontSizePx}px`,
                  lineHeight: tokens.lineHeight,
                  fontVariantNumeric: 'tabular-nums',
                  border: '1px solid #e5e7eb',
                }}
              >
                {/* Header */}
                <header
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: '16px',
                    marginBottom: '12px',
                    paddingBottom: '10px',
                    borderBottom: '1px solid #e5e7eb',
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'baseline',
                        flexWrap: 'wrap',
                        gap: '10px',
                      }}
                    >
                      <h1
                        style={{
                          margin: 0,
                          fontSize: '1.75em',
                          fontWeight: 700,
                          letterSpacing: '-0.01em',
                          color: tokens.primaryColor,
                          lineHeight: 1.2,
                        }}
                      >
                        {doc.displayName}
                      </h1>
                      {doc.selectedIntent && (
                        <span
                          style={{
                            fontSize: '0.96em',
                            fontWeight: 600,
                            color: tokens.accentColor,
                          }}
                        >
                          {doc.selectedIntent}
                        </span>
                      )}
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '4px 12px',
                        marginTop: '6px',
                        fontSize: '0.88em',
                        color: tokens.mutedTextColor,
                      }}
                    >
                      {doc.frontmatter.phone && <span>{doc.frontmatter.phone}</span>}
                      {doc.frontmatter.email &&
                        (emailHref ? (
                          <a
                            href={emailHref}
                            style={{ color: tokens.accentColor, textDecoration: 'none' }}
                          >
                            {doc.frontmatter.email}
                          </a>
                        ) : (
                          <span>{doc.frontmatter.email}</span>
                        ))}
                      {doc.frontmatter.location && <span>{doc.frontmatter.location}</span>}
                      {doc.frontmatter.github &&
                        (githubHref ? (
                          <a
                            href={githubHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ color: tokens.accentColor, textDecoration: 'none' }}
                          >
                            {doc.frontmatter.github}
                          </a>
                        ) : (
                          <span>{doc.frontmatter.github}</span>
                        ))}
                      {doc.frontmatter.website &&
                        (websiteHref ? (
                          <a
                            href={websiteHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ color: tokens.accentColor, textDecoration: 'none' }}
                          >
                            {doc.frontmatter.website}
                          </a>
                        ) : (
                          <span>{doc.frontmatter.website}</span>
                        ))}
                      {doc.frontmatter.education && <span>{doc.frontmatter.education}</span>}
                      {doc.frontmatter.honors && <span>{doc.frontmatter.honors}</span>}
                    </div>
                  </div>

                  {tokens.showPhoto && photoUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={photoUrl}
                      alt="证件照预览"
                      style={{
                        width: '68px',
                        height: '88px',
                        objectFit: 'cover',
                        borderRadius: '4px',
                        border: '1px solid #e5e7eb',
                        flexShrink: 0,
                      }}
                    />
                  )}
                </header>

                {/* Sections */}
                {doc.sections.map((section, sIdx) => (
                  <section key={sIdx} style={{ marginTop: '11px' }}>
                    {section.title && (
                      <h2
                        style={{
                          margin: '0 0 7px 0',
                          fontSize: '1.08em',
                          fontWeight: 700,
                          color: tokens.primaryColor,
                          letterSpacing: '0.01em',
                          ...sectionHeadingStyle,
                        }}
                      >
                        {section.title}
                      </h2>
                    )}

                    {section.looseBlocks.map((block, bIdx) =>
                      renderReactBlock(block, `loose-${sIdx}-${bIdx}`, tokens),
                    )}

                    {section.entries.map((entry, eIdx) => (
                      <div
                        key={eIdx}
                        style={{
                          marginBottom:
                            eIdx === section.entries.length - 1 ? 0 : '8px',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'baseline',
                            justifyContent: 'space-between',
                            gap: '12px',
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'baseline',
                              flexWrap: 'wrap',
                              gap: '6px',
                              minWidth: 0,
                            }}
                          >
                            <h3
                              style={{
                                margin: 0,
                                fontSize: '1.01em',
                                fontWeight: 700,
                                color: tokens.primaryColor,
                              }}
                            >
                              {entry.title}
                            </h3>
                            {entry.subtitle && (
                              <span
                                style={{
                                  fontSize: '0.93em',
                                  color: tokens.mutedTextColor,
                                  fontWeight: 500,
                                }}
                              >
                                {entry.subtitle}
                              </span>
                            )}
                          </div>
                          {entry.period && (
                            <span
                              style={{
                                fontSize: '0.88em',
                                color: tokens.mutedTextColor,
                                whiteSpace: 'nowrap',
                                flexShrink: 0,
                              }}
                            >
                              {entry.period}
                            </span>
                          )}
                        </div>

                        {entry.techLine && (
                          <p
                            style={{
                              margin: '2px 0 4px 0',
                              fontSize: '0.88em',
                              color: tokens.mutedTextColor,
                            }}
                          >
                            {renderReactInlineNodes(
                              entry.techLine,
                              tokens.highlightNumbers,
                              tokens.primaryColor,
                              tokens.accentColor,
                            )}
                          </p>
                        )}

                        {entry.children.map((child, cIdx) =>
                          renderReactBlock(
                            child,
                            `child-${sIdx}-${eIdx}-${cIdx}`,
                            tokens,
                          ),
                        )}
                      </div>
                    ))}
                  </section>
                ))}

                {/* 1-Page A4 Overflow Red-Line Marker */}
                {isOverflow && (
                  <div
                    aria-label="A4 第一页分页线"
                    style={{
                      position: 'absolute',
                      left: 0,
                      right: 0,
                      top: `${A4_HEIGHT_PX}px`,
                      borderTop: '2px dashed #dc2626',
                      pointerEvents: 'none',
                    }}
                  >
                    <span
                      style={{
                        position: 'absolute',
                        right: '8px',
                        top: '-20px',
                        backgroundColor: '#dc2626',
                        color: '#ffffff',
                        fontSize: '10px',
                        fontWeight: 600,
                        padding: '1px 6px',
                        borderRadius: '3px',
                      }}
                    >
                      A4 单页红线 (297mm)
                    </span>
                  </div>
                )}
              </article>
            </div>
          </div>
        )}
      </div>

      <p className="text-[11px] text-[var(--text-muted)]">
        提示：不同浏览器与操作系统字体渲染存在细微差异，最终投递视觉效果请以「打印 / 导出 PDF」生成并归档的 PDF 成稿为准。
      </p>
    </div>
  )
}
