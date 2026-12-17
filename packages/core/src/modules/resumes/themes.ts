import { z } from 'zod'

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

export const LAYOUT_VARIANTS = ['classic-clean', 'modern-accent', 'compact-tech'] as const
export type LayoutVariant = (typeof LAYOUT_VARIANTS)[number]

export const FONT_FAMILIES = ['system-sans', 'noto-serif', 'mono-tech'] as const
export type ResumeFontFamily = (typeof FONT_FAMILIES)[number]

export const SECTION_HEADING_STYLES = ['underline', 'left-bar', 'pill'] as const
export type SectionHeadingStyle = (typeof SECTION_HEADING_STYLES)[number]

export const BULLET_STYLES = ['disc', 'dash', 'square'] as const
export type BulletStyle = (typeof BULLET_STYLES)[number]

export const themeTokensSchema = z.strictObject({
  layoutVariant: z.enum(LAYOUT_VARIANTS).default('classic-clean'),
  pageMarginMm: z.number().min(8).max(24).default(14),
  primaryColor: z.string().regex(HEX_COLOR_RE, 'Color must be #RRGGBB hex').default('#111827'),
  accentColor: z.string().regex(HEX_COLOR_RE, 'Color must be #RRGGBB hex').default('#2563eb'),
  bodyTextColor: z.string().regex(HEX_COLOR_RE, 'Color must be #RRGGBB hex').default('#1f2937'),
  mutedTextColor: z.string().regex(HEX_COLOR_RE, 'Color must be #RRGGBB hex').default('#6b7280'),
  fontFamily: z.enum(FONT_FAMILIES).default('system-sans'),
  baseFontSizePx: z.number().min(10.5).max(16).default(13),
  lineHeight: z.number().min(1.2).max(1.85).default(1.48),
  sectionHeadingStyle: z.enum(SECTION_HEADING_STYLES).default('underline'),
  bulletStyle: z.enum(BULLET_STYLES).default('disc'),
  highlightNumbers: z.boolean().default(true),
  showPhoto: z.boolean().default(false),
})

export type ThemeTokens = z.infer<typeof themeTokensSchema>

export const DEFAULT_THEME_TOKENS: ThemeTokens = themeTokensSchema.parse({})

export interface BuiltinThemeSeed {
  name: string
  layoutVariant: LayoutVariant
  tokens: ThemeTokens
}

export const BUILTIN_THEME_PRESETS: readonly BuiltinThemeSeed[] = [
  {
    name: '经典极简（Classic Clean）',
    layoutVariant: 'classic-clean',
    tokens: themeTokensSchema.parse({
      layoutVariant: 'classic-clean',
      pageMarginMm: 14,
      primaryColor: '#111827',
      accentColor: '#1e3a8a',
      bodyTextColor: '#1f2937',
      mutedTextColor: '#6b7280',
      fontFamily: 'system-sans',
      baseFontSizePx: 13,
      lineHeight: 1.48,
      sectionHeadingStyle: 'underline',
      bulletStyle: 'disc',
      highlightNumbers: true,
      showPhoto: false,
    }),
  },
  {
    name: '现代强调（Modern Accent）',
    layoutVariant: 'modern-accent',
    tokens: themeTokensSchema.parse({
      layoutVariant: 'modern-accent',
      pageMarginMm: 13,
      primaryColor: '#0f172a',
      accentColor: '#2563eb',
      bodyTextColor: '#1e293b',
      mutedTextColor: '#64748b',
      fontFamily: 'system-sans',
      baseFontSizePx: 13,
      lineHeight: 1.46,
      sectionHeadingStyle: 'left-bar',
      bulletStyle: 'square',
      highlightNumbers: true,
      showPhoto: false,
    }),
  },
  {
    name: '紧凑技术（Compact Tech）',
    layoutVariant: 'compact-tech',
    tokens: themeTokensSchema.parse({
      layoutVariant: 'compact-tech',
      pageMarginMm: 11,
      primaryColor: '#111827',
      accentColor: '#0f766e',
      bodyTextColor: '#1f2937',
      mutedTextColor: '#52525b',
      fontFamily: 'mono-tech',
      baseFontSizePx: 12.2,
      lineHeight: 1.4,
      sectionHeadingStyle: 'pill',
      bulletStyle: 'dash',
      highlightNumbers: true,
      showPhoto: false,
    }),
  },
]

export function normalizeThemeTokens(raw: unknown): ThemeTokens {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_THEME_TOKENS }
  }
  const parsed = themeTokensSchema.safeParse(raw)
  if (parsed.success) {
    return parsed.data
  }
  // Best-effort safe fallback merging valid keys only
  const record = raw as Record<string, unknown>
  const partial: Record<string, unknown> = {}
  for (const key of Object.keys(DEFAULT_THEME_TOKENS) as Array<keyof ThemeTokens>) {
    if (record[key] !== undefined) {
      partial[key] = record[key]
    }
  }
  const retry = themeTokensSchema.safeParse(partial)
  return retry.success ? retry.data : { ...DEFAULT_THEME_TOKENS }
}

export function resolveFontStack(fontFamily: ResumeFontFamily): string {
  switch (fontFamily) {
    case 'noto-serif':
      return '"Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", Georgia, "Times New Roman", serif'
    case 'mono-tech':
      return '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif'
    case 'system-sans':
    default:
      return '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif'
  }
}
