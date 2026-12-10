import { ModulePlaceholder } from '@/components/layout/ModulePlaceholder'

export const dynamic = 'force-dynamic'

export default function ApplicationsPage() {
  return (
    <ModulePlaceholder
      title="投递追踪"
      description="管理岗位投递、JD 解析、投递状态历史、沟通记录、笔试与面试轮次。"
      phaseLabel="Phase 1"
    />
  )
}
