import { ModulePlaceholder } from '@/components/layout/ModulePlaceholder'

export const dynamic = 'force-dynamic'

export default function PrepPage() {
  return (
    <ModulePlaceholder
      title="备考资料"
      description="集中阅读由 AI Agent 通过 MCP 生成的公司、岗位与通用备考资料。"
      phaseLabel="Phase 3"
    />
  )
}
