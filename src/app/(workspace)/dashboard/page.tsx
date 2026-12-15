import Link from 'next/link'
import { and, count, eq, isNotNull, isNull, ne, notExists, or } from 'drizzle-orm'
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Briefcase,
  FileText,
  HelpCircle,
  Mic,
  Plug,
} from 'lucide-react'
import { getDb } from '@/db/client'
import {
  applications,
  companies,
  prepMaterials,
  questionBank,
  recordings,
  resumes,
  resumeSnapshotArtifacts,
  resumeSnapshots,
} from '@/db/schema'
import { resolveLocalOwnerActor } from '@/modules/auth/service'

export const dynamic = 'force-dynamic'

function formatExtractionStatusLabel(status: string | null): string {
  switch (status) {
    case 'low_text_warning':
      return '提取文本偏少'
    case 'empty_or_scanned':
      return '疑似扫描件或空文本'
    case 'failed':
      return '解析失败'
    case 'pending':
      return '等待解析'
    default:
      return '需人工校对'
  }
}

export default async function DashboardPage() {
  const db = await getDb()
  const actor = await resolveLocalOwnerActor(db)

  if (!actor) return null

  const [
    [companyTotal],
    [applicationTotal],
    [resumeTotal],
    [prepTotal],
    [questionTotal],
    [recordingTotal],
    pendingPdfSnapshots,
    lowTextResumes,
    [unassignedRecordingCount],
  ] = await Promise.all([
    db
      .select({ value: count() })
      .from(companies)
      .where(and(eq(companies.userId, actor.userId), eq(companies.isArchived, false))),
    db
      .select({ value: count() })
      .from(applications)
      .where(and(eq(applications.userId, actor.userId), eq(applications.isArchived, false))),
    db
      .select({ value: count() })
      .from(resumes)
      .where(and(eq(resumes.userId, actor.userId), eq(resumes.isArchived, false))),
    db
      .select({ value: count() })
      .from(prepMaterials)
      .where(and(eq(prepMaterials.userId, actor.userId), eq(prepMaterials.isArchived, false))),
    db
      .select({ value: count() })
      .from(questionBank)
      .where(and(eq(questionBank.userId, actor.userId), eq(questionBank.isArchived, false))),
    db
      .select({ value: count() })
      .from(recordings)
      .where(and(eq(recordings.userId, actor.userId), eq(recordings.isArchived, false))),
    db
      .select({
        snapshotId: resumeSnapshots.id,
        applicationId: resumeSnapshots.applicationId,
        label: resumeSnapshots.label,
        roleTitle: applications.roleTitle,
      })
      .from(resumeSnapshots)
      .innerJoin(
        applications,
        and(
          eq(applications.userId, actor.userId),
          eq(applications.id, resumeSnapshots.applicationId),
          eq(applications.isArchived, false),
        ),
      )
      .where(
        and(
          eq(resumeSnapshots.userId, actor.userId),
          eq(resumeSnapshots.isActive, true),
          notExists(
            db
              .select({ id: resumeSnapshotArtifacts.id })
              .from(resumeSnapshotArtifacts)
              .where(
                and(
                  eq(resumeSnapshotArtifacts.userId, actor.userId),
                  eq(resumeSnapshotArtifacts.snapshotId, resumeSnapshots.id),
                  eq(resumeSnapshotArtifacts.isCurrent, true),
                ),
              ),
          ),
        ),
      )
      .limit(5),
    db
      .select({
        id: resumes.id,
        title: resumes.title,
        extractionStatus: resumes.extractionStatus,
      })
      .from(resumes)
      .where(
        and(
          eq(resumes.userId, actor.userId),
          eq(resumes.isArchived, false),
          eq(resumes.sourceType, 'uploaded_pdf'),
          isNotNull(resumes.extractionStatus),
          ne(resumes.extractionStatus, 'ok'),
          or(isNull(resumes.textSource), ne(resumes.textSource, 'manual_override')),
        ),
      )
      .limit(5),
    db
      .select({ value: count() })
      .from(recordings)
      .where(
        and(
          eq(recordings.userId, actor.userId),
          eq(recordings.isArchived, false),
          isNull(recordings.interviewId),
        ),
      ),
  ])

  const stats = [
    { label: '投递岗位', value: applicationTotal?.value ?? 0, href: '/applications', icon: Briefcase },
    { label: '简历母版', value: resumeTotal?.value ?? 0, href: '/resumes', icon: FileText },
    { label: '备考资料', value: prepTotal?.value ?? 0, href: '/prep', icon: BookOpen },
    { label: '面试题库', value: questionTotal?.value ?? 0, href: '/questions', icon: HelpCircle },
    { label: '面试录音', value: recordingTotal?.value ?? 0, href: '/recordings', icon: Mic },
  ]

  const isEmpty = (applicationTotal?.value ?? 0) === 0 && (resumeTotal?.value ?? 0) === 0
  const hasActionableReminders =
    pendingPdfSnapshots.length > 0 ||
    lowTextResumes.length > 0 ||
    (unassignedRecordingCount?.value ?? 0) > 0

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">工作台</h1>
        <p className="text-sm text-[var(--text-secondary)]">
          已收录 <span className="tabular-nums font-medium text-[var(--text-primary)]">{companyTotal?.value ?? 0}</span> 家公司，所有数据与资产完全归属你自己。
        </p>
      </div>

      {/* Metrics Row */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" aria-label="核心数据概览">
        {stats.map((item) => {
          const Icon = item.icon
          return (
            <Link
              key={item.label}
              href={item.href}
              className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 transition-colors hover:border-[var(--border-strong)]"
            >
              <div className="flex items-center justify-between text-[var(--text-muted)]">
                <span className="text-xs font-medium">{item.label}</span>
                <Icon className="h-4 w-4 transition-colors group-hover:text-[var(--accent)]" />
              </div>
              <p className="tabular-nums mt-3 text-2xl font-semibold tracking-tight">{item.value}</p>
            </Link>
          )
        })}
      </section>

      {/* Actionable Reminders */}
      {hasActionableReminders && (
        <section
          aria-label="待处理行动提醒"
          className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5"
        >
          <div className="flex items-center gap-2 text-sm font-semibold">
            <AlertCircle className="h-4 w-4 text-[var(--warning)]" />
            <h2>待处理提醒</h2>
          </div>

          <div className="space-y-2">
            {pendingPdfSnapshots.map((item) => (
              <Link
                key={item.snapshotId}
                href={`/applications/${item.applicationId}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-2.5 text-xs transition-colors hover:border-[var(--border-strong)]"
              >
                <span>
                  <strong className="font-medium text-amber-700 dark:text-amber-300">
                    待补传 PDF
                  </strong>{' '}
                  · {item.roleTitle}（快照：{item.label}）
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--accent)]">
                  立即补传 <ArrowRight className="h-3.5 w-3.5" />
                </span>
              </Link>
            ))}

            {lowTextResumes.map((item) => (
              <Link
                key={item.id}
                href={`/resumes/${item.id}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-2.5 text-xs transition-colors hover:border-[var(--border-strong)]"
              >
                <span>
                  <strong className="font-medium text-amber-700 dark:text-amber-300">
                    PDF 文本质量告警
                  </strong>{' '}
                  · {item.title}（{formatExtractionStatusLabel(item.extractionStatus)}）
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--accent)]">
                  前往校对文本 <ArrowRight className="h-3.5 w-3.5" />
                </span>
              </Link>
            ))}

            {(unassignedRecordingCount?.value ?? 0) > 0 && (
              <Link
                href="/recordings"
                className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-2.5 text-xs transition-colors hover:border-[var(--border-strong)]"
              >
                <span>
                  <strong className="font-medium text-[var(--text-primary)]">
                    未关联录音箱
                  </strong>{' '}
                  · 有{' '}
                  <span className="tabular-nums font-semibold">
                    {unassignedRecordingCount?.value ?? 0}
                  </span>{' '}
                  条面试录音尚未绑定至具体面试轮次
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--accent)]">
                  立即整理 <ArrowRight className="h-3.5 w-3.5" />
                </span>
              </Link>
            )}
          </div>
        </section>
      )}

      {/* Onboarding Cards */}
      {isEmpty && (
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
          <div className="mb-5">
            <h2 className="text-base font-semibold">快速开始</h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              从下面任意一步起步，AI Agent 也可通过 MCP 直接读取与归档你的全部面试记录。
            </p>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <Link
              href="/resumes"
              className="group flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 transition-colors hover:border-[var(--border-strong)]"
            >
              <div>
                <p className="text-sm font-medium">1. 导入或新建简历</p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  支持 Markdown 在线排版导出 A4 PDF，或直接上传你已有的 PDF 简历母版。
                </p>
              </div>
              <span className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)]">
                前往简历中心 <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </Link>

            <Link
              href="/applications"
              className="group flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 transition-colors hover:border-[var(--border-strong)]"
            >
              <div>
                <p className="text-sm font-medium">2. 记录第一条投递</p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  贴入岗位 JD 并冻结本次实际投递的简历快照，后续更新母版也不会覆盖历史记录。
                </p>
              </div>
              <span className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)]">
                前往投递追踪 <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </Link>

            <Link
              href="/settings"
              className="group flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 transition-colors hover:border-[var(--border-strong)]"
            >
              <div>
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  <Plug className="h-4 w-4 text-[var(--accent)]" />
                  <span>3. 接入 AI Agent (MCP)</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  支持通过本地 stdio MCP 接入 Cursor、Claude Code、Antigravity 等 AI 助手。
                </p>
              </div>
              <span className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)]">
                配置 MCP 接入 <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </Link>
          </div>
        </section>
      )}
    </div>
  )
}
