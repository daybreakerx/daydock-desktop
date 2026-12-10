import { ModulePlaceholder } from '@/components/layout/ModulePlaceholder'

export const dynamic = 'force-dynamic'

export default function ProfilePage() {
  return (
    <ModulePlaceholder
      title="个人资料与 AI 背景库"
      description="全字段可选的个人基础档案，以及不写进简历、仅供 AI 备考参考的项目深层背景库。"
      phaseLabel="Phase 1"
    />
  )
}
