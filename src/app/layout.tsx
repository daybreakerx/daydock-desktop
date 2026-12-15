import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'DayDock — 个人面试归档与备考工作台',
  description: '资产自有、平台无关、AI 原生的个人面试归档与备考工作台',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `(function(){try{var t=localStorage.getItem('daydock-theme');var r=document.documentElement;if(t==='dark'){r.classList.add('dark');}else if(t==='light'){r.classList.add('light');}}catch(e){}})();` }} />
      </head>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  )
}
