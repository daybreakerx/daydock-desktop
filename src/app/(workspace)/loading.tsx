export default function WorkspaceLoading() {
  return (
    <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="页面加载中">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-2">
          <div className="h-6 w-40 rounded-lg bg-[var(--bg-subtle)]" />
          <div className="h-3.5 w-64 rounded-md bg-[var(--bg-subtle)]" />
        </div>
        <div className="h-9 w-24 rounded-lg bg-[var(--bg-subtle)]" />
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="h-24 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
          >
            <div className="h-3 w-20 rounded bg-[var(--bg-subtle)]" />
            <div className="mt-4 h-7 w-16 rounded-md bg-[var(--bg-subtle)]" />
          </div>
        ))}
      </div>

      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-12 rounded-lg bg-[var(--bg-subtle)]/70" />
        ))}
      </div>
    </div>
  )
}
