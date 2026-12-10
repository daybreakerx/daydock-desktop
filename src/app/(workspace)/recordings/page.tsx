import { ModulePlaceholder } from '@/components/layout/ModulePlaceholder'

export const dynamic = 'force-dynamic'

export default function RecordingsPage() {
  return (
    <ModulePlaceholder
      title="面试录音"
      description="归档大体积原始面试录音、未关联录音箱、Range 拖拽回放与逐字稿。"
      phaseLabel="Phase 1"
    />
  )
}
