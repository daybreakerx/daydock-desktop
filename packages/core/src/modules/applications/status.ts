import type { ApplicationStatus } from '../../db/schema'

export const STATUS_META: Record<
  ApplicationStatus,
  { label: string; badgeClass: string }
> = {
  saved: {
    label: '已收藏',
    badgeClass: 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]',
  },
  applied: {
    label: '已投递',
    badgeClass: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  },
  screening: {
    label: '简历初筛',
    badgeClass: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  },
  written_test: {
    label: '笔试测评',
    badgeClass: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  },
  interviewing: {
    label: '面试推进中',
    badgeClass: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400',
  },
  offer: {
    label: '收到 Offer',
    badgeClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  },
  offer_accepted: {
    label: '已接 Offer',
    badgeClass: 'bg-emerald-600/15 text-emerald-700 dark:text-emerald-300',
  },
  offer_declined: {
    label: '婉拒 Offer',
    badgeClass: 'bg-[var(--bg-subtle)] text-[var(--text-muted)]',
  },
  rejected: {
    label: '流程终止',
    badgeClass: 'bg-red-500/10 text-[var(--danger)]',
  },
  withdrawn: {
    label: '主动撤回',
    badgeClass: 'bg-[var(--bg-subtle)] text-[var(--text-muted)]',
  },
}

export function getStatusLabel(status: string): string {
  return STATUS_META[status as ApplicationStatus]?.label ?? status
}

export function getStatusBadgeClass(status: string): string {
  return (
    STATUS_META[status as ApplicationStatus]?.badgeClass ??
    'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
  )
}
