export interface GlobalSearchItem {
  id: string
  type: 'application' | 'company' | 'resume' | 'prep' | 'question'
  title: string
  subtitle: string
  href: string
  badge?: string
}
