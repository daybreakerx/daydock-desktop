import { extractText } from 'unpdf'

export type PdfExtractionStatus =
  | 'ok'
  | 'low_text_warning'
  | 'empty_or_scanned'
  | 'failed'

export type ResumeTextSource = 'extracted' | 'manual_override'

export interface PdfExtractionResult {
  text: string
  totalPages: number
  nonWhitespaceChars: number
  emptyPages: number
  garbledRatio: number
  extractionStatus: PdfExtractionStatus
  textSource: ResumeTextSource
}

const MAX_EXTRACTED_TEXT_CHARS = 300_000

const GARBLED_CHAR_RE = /[\uFFFD\uE000-\uF8FF\x00-\x08\x0B\x0C\x0E-\x1F]/g

export function classifyPdfExtractionQuality(pages: string[]): {
  text: string
  totalPages: number
  nonWhitespaceChars: number
  emptyPages: number
  garbledRatio: number
  extractionStatus: PdfExtractionStatus
} {
  const totalPages = pages.length
  const normalizedPages = pages.map((page) =>
    page
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .trim(),
  )
  const rawText = normalizedPages.filter((p) => p.length > 0).join('\n\n---\n\n')
  const text =
    rawText.length > MAX_EXTRACTED_TEXT_CHARS
      ? rawText.slice(0, MAX_EXTRACTED_TEXT_CHARS)
      : rawText
  const compact = text.replace(/\s+/g, '')
  const nonWhitespaceChars = compact.length

  let emptyPages = 0
  for (const page of normalizedPages) {
    if (page.replace(/\s+/g, '').length < 20) {
      emptyPages += 1
    }
  }

  const garbledMatches = compact.match(GARBLED_CHAR_RE)
  const garbledCount = garbledMatches ? garbledMatches.length : 0
  const garbledRatio = nonWhitespaceChars > 0 ? garbledCount / nonWhitespaceChars : 0

  let extractionStatus: PdfExtractionStatus = 'ok'
  if (totalPages === 0 || nonWhitespaceChars < 40 || emptyPages === totalPages) {
    extractionStatus = 'empty_or_scanned'
  } else if (
    nonWhitespaceChars < 180 ||
    emptyPages / totalPages >= 0.5 ||
    garbledRatio >= 0.08
  ) {
    extractionStatus = 'low_text_warning'
  }

  return {
    text,
    totalPages,
    nonWhitespaceChars,
    emptyPages,
    garbledRatio,
    extractionStatus,
  }
}

export async function extractPdfResumeText(
  pdfBytes: Uint8Array,
): Promise<PdfExtractionResult> {
  try {
    // Copy into fresh Uint8Array because pdf.js may transfer/detach ArrayBuffers
    const copy = new Uint8Array(pdfBytes.byteLength)
    copy.set(pdfBytes)
    const extracted = await extractText(copy, { mergePages: false })
    const pages = Array.isArray(extracted.text)
      ? extracted.text
      : [String(extracted.text ?? '')]
    const metrics = classifyPdfExtractionQuality(pages)
    return {
      ...metrics,
      textSource: 'extracted',
    }
  } catch {
    return {
      text: '',
      totalPages: 0,
      nonWhitespaceChars: 0,
      emptyPages: 0,
      garbledRatio: 0,
      extractionStatus: 'failed',
      textSource: 'extracted',
    }
  }
}
