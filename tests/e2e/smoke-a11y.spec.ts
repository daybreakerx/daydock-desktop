import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const CORE_ROUTES = [
  { path: '/dashboard', heading: /工作台|概览|Dashboard/i },
  { path: '/profile', heading: /个人资料|AI/i },
  { path: '/resumes', heading: /简历/i },
  { path: '/companies', heading: /公司/i },
  { path: '/applications', heading: /投递/i },
  { path: '/prep', heading: /备考/i },
  { path: '/questions', heading: /题库/i },
  { path: '/recordings', heading: /录音/i },
  { path: '/settings', heading: /工作台设置/i },
]

test.describe('DayDock E2E & WCAG 2.2 AA Accessibility Gate', () => {
  test('renders all core routes cleanly with zero runtime errors and passes WCAG 2.2 AA axe checks', async ({
    page,
  }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    for (const route of CORE_ROUTES) {
      await page.goto(route.path, { waitUntil: 'networkidle' })
      const h1 = page.locator('h1').first()
      await expect(h1).toBeVisible()
      await expect(h1).toHaveText(route.heading)

      const axeResults = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()

      const blocking = axeResults.violations.filter(
        (v) => v.impact === 'critical' || v.impact === 'serious',
      )
      expect(
        blocking,
        `WCAG 2.2 AA violations on ${route.path}: ${JSON.stringify(
          blocking.map((b) => ({
            id: b.id,
            impact: b.impact,
            help: b.help,
            nodes: b.nodes.map((n) => n.html),
          })),
          null,
          2,
        )}`,
      ).toEqual([])
    }

    expect(pageErrors).toEqual([])
  })

  test('navigates all /settings tabs, verifies Migration & Archive UI, and downloads live archives', async ({
    page,
    request,
  }) => {
    await page.goto('/settings', { waitUntil: 'networkidle' })

    await expect(page.getByRole('heading', { name: '本地 stdio MCP 接入' })).toBeVisible()

    // Switch to Migration & Export tab
    await page.getByRole('tab', { name: '迁移与导出中心' }).click()
    await expect(page.getByText('系统无损迁移包（.daydock.zip）')).toBeVisible()
    await expect(page.getByText('人类可读个人资料归档')).toBeVisible()
    await expect(page.getByText('明文敏感数据安全提醒')).toBeVisible()
    await expect(page.getByText('包含原始面试录音文件')).toBeVisible()
    await expect(page.getByText('包含高敏感 AI 背景笔记')).toBeVisible()

    const exportAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
    const exportBlocking = exportAxe.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious',
    )
    expect(exportBlocking).toEqual([])

    // Switch to Security & Audit tab
    await page.getByRole('tab', { name: '安全与审计日志' }).click()
    await expect(page.getByText('本地数据隐私与安全边界')).toBeVisible()
    await expect(page.getByText('结构化安全审计日志')).toBeVisible()

    const secAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
    const secBlocking = secAxe.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious',
    )
    expect(secBlocking).toEqual([])

    // Verify live HTTP endpoints return valid ZIP binaries & audit log entries
    const sysRes = await request.get('/api/export/system')
    expect(sysRes.status()).toBe(200)
    expect(sysRes.headers()['content-type']).toContain('application/zip')
    const sysBuf = await sysRes.body()
    expect(sysBuf.subarray(0, 2).toString('ascii')).toBe('PK')

    const readRes = await request.get('/api/export/readable?includeRecordings=0&includeSensitiveNotes=0')
    expect(readRes.status()).toBe(200)
    expect(readRes.headers()['content-type']).toContain('application/zip')
    const readBuf = await readRes.body()
    expect(readBuf.subarray(0, 2).toString('ascii')).toBe('PK')

    const auditRes = await request.get('/api/settings/security/audit-logs?eventPrefix=portability.')
    expect(auditRes.status()).toBe(200)
    const auditBody = (await auditRes.json()) as { items: Array<{ event: string }> }
    expect(auditBody.items.some((i) => i.event === 'portability.system_exported')).toBe(true)
    expect(auditBody.items.some((i) => i.event === 'portability.readable_exported')).toBe(true)
  })
})
