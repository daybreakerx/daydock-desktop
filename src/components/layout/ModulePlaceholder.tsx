import Link from 'next/link'

export function ModulePlaceholder({
  title,
  description,
  phaseLabel,
}: {
  title: string
  description: string
  phaseLabel: string
}) {
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">{description}</p>
        </div>
        <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)]">
          {phaseLabel}
        </span>
      </div>

      <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-8 text-center">
        <p className="text-sm font-medium text-[var(--text-primary)]">底层数据模型与接口规范已就绪</p>
        <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
          当前处于 Phase 0 架构底座阶段，该模块的数据库表、租户隔离约束与迁移脚本已全部落库，交互界面将在下一垂直切片中上线。
        </p>
        <Link
          href="/dashboard"
          className="mt-5 inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
        >
          返回工作台
        </Link>
      </div>
    </div>
  )
}
