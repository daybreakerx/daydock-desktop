'use client'

import { useState } from 'react'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  FileArchive,
  FolderTree,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Upload,
  XCircle,
} from 'lucide-react'

export interface ImportSessionItem {
  id: string
  status: string
  mode: string
  stagingStorageKey: string
  manifestJson: unknown
  conflictPlanJson: unknown
  progressJson: Record<string, unknown>
  errorMessage: string | null
  createdAt: string
  updatedAt: string
}

interface ConflictItem {
  key: string
  entity: string
  id: string
  label: string
  localUpdatedAt: string | null
  backupUpdatedAt: string | null
  detail?: string
}

interface PreflightResult {
  session: ImportSessionItem
  manifest: {
    formatVersion: number
    sourceUserId: string
    exportedAt: string
    counts: Record<string, number>
    assets: Array<{ id: string; originalName: string; byteSize: number }>
  }
  archiveStats: {
    totalArchiveBytes: number
    entryCount: number
    totalDeclaredUncompressedBytes: number
    isZip64: boolean
  }
  conflicts: ConflictItem[]
}

interface SystemExportPlan {
  manifest: Record<string, unknown>
  data: Record<string, unknown>
  assetDownloads: Array<{
    id: string
    archivePath: string
    byteSize: number
    sha256: string
    downloadUrl: string
  }>
  estimatedTotalBytes: number
  thresholdBytes: number
  storageDriver: 'local' | 'r2'
  recommendClientStreaming: boolean
}

interface ReadableArchivePlan {
  filename: string
  summary: {
    textFileCount: number
    binaryFileCount: number
    estimatedTotalBytes: number
    excludedSensitiveNotes: number
    excludedRecordings: number
  }
  textEntries: Array<{ archivePath: string; content: string }>
  binaryDownloads: Array<{
    archivePath: string
    assetId: string
    byteSize: number
    downloadUrl: string
  }>
  storageDriver: 'local' | 'r2'
  recommendClientStreaming: boolean
}

interface FileSystemWritableLike {
  write(data: Uint8Array): Promise<void>
  close(): Promise<void>
  abort?: () => Promise<void>
}

interface WindowWithSavePicker extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string
    types?: Array<{ description?: string; accept: Record<string, string[]> }>
  }) => Promise<{ createWritable: () => Promise<FileSystemWritableLike> }>
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

const STATUS_LABELS: Record<string, string> = {
  preflight: '待预检',
  verified: '预检通过',
  staging_blobs: '文件转存中',
  committing: '写入数据库中',
  completed: '已完成',
  failed: '失败（可重试）',
  cancelled: '已取消',
}

async function streamZipToBrowser(options: {
  suggestedName: string
  textFiles: Array<{ path: string; text: string }>
  binaryFiles: Array<{ path: string; downloadUrl: string; byteSize: number }>
  onProgress: (msg: string) => void
}): Promise<'saved_disk' | 'blob_download'> {
  const picker = (window as WindowWithSavePicker).showSaveFilePicker
  let writable: FileSystemWritableLike | null = null
  const fallbackChunks: BlobPart[] = []

  if (typeof picker === 'function') {
    const handle = await picker({
      suggestedName: options.suggestedName,
      types: [{ description: 'ZIP Archive', accept: { 'application/zip': ['.zip'] } }],
    })
    writable = await handle.createWritable()
  }

  let writeChain: Promise<void> = Promise.resolve()
  let streamError: unknown = null
  const encoder = new TextEncoder()

  try {
    const zip = new Zip((err, chunk, final) => {
      if (err) {
        streamError = err
        return
      }
      if (writable) {
        const copy = new Uint8Array(chunk)
        writeChain = writeChain
          .then(() => writable!.write(copy))
          .catch((e) => {
            streamError = e
          })
        if (final) {
          writeChain = writeChain
            .then(() => writable!.close())
            .catch((e) => {
              streamError = e
            })
        }
      } else {
        fallbackChunks.push(new Uint8Array(chunk))
      }
    })

    for (const tf of options.textFiles) {
      if (streamError) throw streamError
      const entry = new ZipDeflate(tf.path, { level: 6 })
      zip.add(entry)
      entry.push(encoder.encode(tf.text), true)
      await writeChain
    }

    for (let i = 0; i < options.binaryFiles.length; i += 1) {
      if (streamError) throw streamError
      const bf = options.binaryFiles[i]!
      options.onProgress(
        `正在直拉媒体文件 (${i + 1}/${options.binaryFiles.length})：${bf.path}`,
      )
      const res = await fetch(bf.downloadUrl)
      if (!res.ok) {
        throw new Error(`下载资源失败 (${res.status}): ${bf.path}`)
      }
      const pass = new ZipPassThrough(bf.path)
      zip.add(pass)
      if (res.body) {
        const reader = res.body.getReader()
        while (true) {
          if (streamError) {
            await reader.cancel().catch(() => {})
            throw streamError
          }
          const { done, value } = await reader.read()
          if (done) break
          if (value) {
            pass.push(value, false)
            // Backpressure: wait for disk write before pulling next network chunk
            await writeChain
          }
        }
        pass.push(new Uint8Array(0), true)
        await writeChain
      } else {
        const arr = new Uint8Array(await res.arrayBuffer())
        pass.push(arr, true)
        await writeChain
      }
    }

    zip.end()
    await writeChain
    if (streamError) throw streamError

    if (writable) {
      return 'saved_disk'
    }

    const blob = new Blob(fallbackChunks, { type: 'application/zip' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = options.suggestedName
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 5_000)
    return 'blob_download'
  } catch (err) {
    if (writable) {
      if (typeof writable.abort === 'function') {
        await writable.abort().catch(() => {})
      } else {
        await writable.close().catch(() => {})
      }
    }
    throw err
  }
}

export function PortabilitySettingsPanel(props: {
  storageDriver: 'local' | 'r2'
  exportThresholdMb: number
  initialSessions: ImportSessionItem[]
}) {
  // --- System Export State ---
  const [exportBusy, setExportBusy] = useState(false)
  const [exportMessage, setExportMessage] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [showLargeFallbackHint, setShowLargeFallbackHint] = useState(false)

  // --- Readable Archive State ---
  const [includeRecordings, setIncludeRecordings] = useState(false)
  const [includeSensitiveNotes, setIncludeSensitiveNotes] = useState(false)
  const [readableBusy, setReadableBusy] = useState(false)
  const [readableMessage, setReadableMessage] = useState<string | null>(null)
  const [readableError, setReadableError] = useState<string | null>(null)

  // --- System Import State ---
  const [sessions, setSessions] = useState<ImportSessionItem[]>(props.initialSessions)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge')
  const [importBusy, setImportBusy] = useState(false)
  const [importStage, setImportStage] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [importSuccess, setImportSuccess] = useState<string | null>(null)
  const [preflight, setPreflight] = useState<PreflightResult | null>(null)
  const [defaultResolution, setDefaultResolution] = useState<'keep_local' | 'use_backup'>('keep_local')
  const [overrides, setOverrides] = useState<Record<string, 'keep_local' | 'use_backup'>>({})
  const [replaceAckChecked, setReplaceAckChecked] = useState(false)
  const [replaceConfirmPhrase, setReplaceConfirmPhrase] = useState('')

  const supportsFilePicker =
    typeof window !== 'undefined' &&
    typeof (window as WindowWithSavePicker).showSaveFilePicker === 'function'

  async function handleSystemExport(metadataOnly = false) {
    setExportBusy(true)
    setExportError(null)
    setExportMessage('正在生成一致性数据快照清单…')
    setShowLargeFallbackHint(false)

    try {
      const planRes = await fetch(
        `/api/export/system?mode=plan${metadataOnly ? '&metadataOnly=1' : ''}`,
      )
      if (!planRes.ok) {
        const err = (await planRes.json().catch(() => null)) as { error?: { message?: string } } | null
        throw new Error(err?.error?.message ?? '获取导出清单失败')
      }
      const plan = (await planRes.json()) as SystemExportPlan
      const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '')
      const suggestedName = metadataOnly
        ? `DayDock-Backup-${dateTag}.metadata-only.daydock.zip`
        : `DayDock-Backup-${dateTag}.daydock.zip`

      if (!plan.recommendClientStreaming) {
        setExportMessage('正在下载迁移包…')
        const a = document.createElement('a')
        a.href = `/api/export/system${metadataOnly ? '?metadataOnly=1' : ''}`
        a.download = suggestedName
        document.body.appendChild(a)
        a.click()
        a.remove()
        setExportMessage(
          `已触发下载 ${suggestedName}（约 ${formatBytes(plan.estimatedTotalBytes)}）。`,
        )
        return
      }

      // Large cloud export: Chromium streams to disk via showSaveFilePicker;
      // non-Chromium degrades gracefully for > 180 MB archives.
      if (!supportsFilePicker && plan.estimatedTotalBytes > 180 * 1024 * 1024) {
        setShowLargeFallbackHint(true)
        setExportMessage(null)
        return
      }

      setExportMessage(
        supportsFilePicker
          ? `检测到云端大体积归档（${formatBytes(plan.estimatedTotalBytes)}），请选择本地保存路径开始流式直拉…`
          : `正在浏览器内打包下载（${formatBytes(plan.estimatedTotalBytes)}）…`,
      )

      const mode = await streamZipToBrowser({
        suggestedName,
        textFiles: [
          { path: 'manifest.json', text: JSON.stringify(plan.manifest, null, 2) },
          { path: 'data.json', text: JSON.stringify(plan.data) },
        ],
        binaryFiles: plan.assetDownloads.map((a) => ({
          path: a.archivePath,
          downloadUrl: a.downloadUrl,
          byteSize: a.byteSize,
        })),
        onProgress: (msg) => setExportMessage(msg),
      })

      setExportMessage(
        mode === 'saved_disk'
          ? `已完成流式写入磁盘：${suggestedName}`
          : `已完成打包并触发下载：${suggestedName}`,
      )
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        setExportMessage('已取消保存。')
      } else {
        setExportError((err as Error)?.message ?? '导出失败')
        setExportMessage(null)
      }
    } finally {
      setExportBusy(false)
    }
  }

  async function handleReadableExport() {
    setReadableBusy(true)
    setReadableError(null)
    setReadableMessage('正在整理人类可读归档清单…')

    const params = new URLSearchParams({
      includeRecordings: includeRecordings ? '1' : '0',
      includeSensitiveNotes: includeSensitiveNotes ? '1' : '0',
    })

    try {
      const planRes = await fetch(`/api/export/readable?mode=plan&${params.toString()}`)
      if (!planRes.ok) {
        const err = (await planRes.json().catch(() => null)) as { error?: { message?: string } } | null
        throw new Error(err?.error?.message ?? '生成归档清单失败')
      }
      const plan = (await planRes.json()) as ReadableArchivePlan

      if (!plan.recommendClientStreaming) {
        const a = document.createElement('a')
        a.href = `/api/export/readable?${params.toString()}`
        a.download = plan.filename
        document.body.appendChild(a)
        a.click()
        a.remove()
        setReadableMessage(
          `已触发下载 ${plan.filename}（${plan.summary.textFileCount} 份文档，${plan.summary.binaryFileCount} 份附件，约 ${formatBytes(plan.summary.estimatedTotalBytes)}）。`,
        )
        return
      }

      if (!supportsFilePicker && plan.summary.estimatedTotalBytes > 180 * 1024 * 1024) {
        setReadableError(
          '当前归档（含原始录音）超过 180 MB 且当前浏览器不支持磁盘流式写入。请换用 Chrome / Edge，或先取消勾选「包含原始面试录音文件」导出全部文本与简历归档。',
        )
        setReadableMessage(null)
        return
      }

      setReadableMessage(
        `检测到云端较大归档（${formatBytes(plan.summary.estimatedTotalBytes)}），正在直拉生成 ${plan.filename}…`,
      )
      const mode = await streamZipToBrowser({
        suggestedName: plan.filename,
        textFiles: plan.textEntries.map((t) => ({ path: t.archivePath, text: t.content })),
        binaryFiles: plan.binaryDownloads.map((b) => ({
          path: b.archivePath,
          downloadUrl: b.downloadUrl,
          byteSize: b.byteSize,
        })),
        onProgress: (msg) => setReadableMessage(msg),
      })

      setReadableMessage(
        mode === 'saved_disk'
          ? `已完成流式写入磁盘：${plan.filename}`
          : `已完成打包并触发下载：${plan.filename}`,
      )
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        setReadableMessage('已取消保存。')
      } else {
        setReadableError((err as Error)?.message ?? '归档导出失败')
        setReadableMessage(null)
      }
    } finally {
      setReadableBusy(false)
    }
  }

  async function handleUploadAndPreflight() {
    if (!selectedFile) return
    setImportBusy(true)
    setImportError(null)
    setImportSuccess(null)
    setPreflight(null)
    setOverrides({})
    setReplaceAckChecked(false)
    setReplaceConfirmPhrase('')

    try {
      setImportStage('1/3 创建导入会话并申请暂存上传地址…')
      const createRes = await fetch('/api/imports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          byteSize: selectedFile.size,
          mode: importMode,
          filename: selectedFile.name,
        }),
      })
      if (!createRes.ok) {
        const err = (await createRes.json().catch(() => null)) as { error?: { message?: string } } | null
        throw new Error(err?.error?.message ?? '创建导入会话失败')
      }
      const created = (await createRes.json()) as {
        session: ImportSessionItem
        upload: { url: string; method: 'PUT'; headers: Record<string, string> }
      }
      setSessions((prev) => [created.session, ...prev])

      setImportStage(`2/3 正在上传 ${selectedFile.name}（${formatBytes(selectedFile.size)}）…`)
      const putRes = await fetch(created.upload.url, {
        method: 'PUT',
        headers: {
          'Content-Type': created.upload.headers['Content-Type'] ?? 'application/zip',
        },
        body: selectedFile,
      })
      if (!putRes.ok) {
        throw new Error(`上传迁移包失败（HTTP ${putRes.status}）`)
      }

      setImportStage('3/3 正在执行 ZIP 校验、结构预检与冲突检测…')
      const preRes = await fetch(`/api/imports/${created.session.id}/preflight`, {
        method: 'POST',
      })
      if (!preRes.ok) {
        const err = (await preRes.json().catch(() => null)) as { error?: { message?: string } } | null
        throw new Error(err?.error?.message ?? '迁移包预检失败')
      }
      const preData = (await preRes.json()) as PreflightResult
      setPreflight(preData)
      setSessions((prev) =>
        prev.map((s) => (s.id === preData.session.id ? preData.session : s)),
      )
      setImportStage(null)
    } catch (err) {
      setImportError((err as Error)?.message ?? '上传预检失败')
      setImportStage(null)
    } finally {
      setImportBusy(false)
    }
  }

  async function handleRepreflight(session: ImportSessionItem) {
    setImportBusy(true)
    setImportError(null)
    setImportSuccess(null)
    setImportStage('正在重新执行 ZIP 校验与冲突扫描…')
    try {
      const preRes = await fetch(`/api/imports/${session.id}/preflight`, {
        method: 'POST',
      })
      if (!preRes.ok) {
        const err = (await preRes.json().catch(() => null)) as { error?: { message?: string } } | null
        throw new Error(err?.error?.message ?? '重新预检失败')
      }
      const preData = (await preRes.json()) as PreflightResult
      setImportMode(preData.session.mode === 'replace' ? 'replace' : 'merge')
      setPreflight(preData)
      setSessions((prev) =>
        prev.map((s) => (s.id === preData.session.id ? preData.session : s)),
      )
    } catch (err) {
      setImportError((err as Error)?.message ?? '重新预检失败')
    } finally {
      setImportBusy(false)
      setImportStage(null)
    }
  }

  async function handleCommitImport(
    sessionId: string,
    overrideSession?: ImportSessionItem,
  ) {
    const effectiveMode: 'merge' | 'replace' =
      overrideSession?.mode === 'replace'
        ? 'replace'
        : overrideSession?.mode === 'merge'
          ? 'merge'
          : importMode

    if (effectiveMode === 'replace') {
      if (overrideSession && preflight?.session.id !== sessionId) {
        // Re-open preflight panel so user explicitly confirms REPLACE before retrying
        await handleRepreflight(overrideSession)
        return
      }
      if (!replaceAckChecked || replaceConfirmPhrase.trim() !== 'REPLACE') {
        setImportError('清空覆盖模式必须勾选风险确认并输入 REPLACE')
        return
      }
    }

    const effectiveConflictPlan =
      effectiveMode === 'merge'
        ? overrideSession?.conflictPlanJson &&
          typeof overrideSession.conflictPlanJson === 'object'
          ? overrideSession.conflictPlanJson
          : {
              defaultResolution,
              overrides,
            }
        : undefined

    setImportBusy(true)
    setImportError(null)
    setImportStage('正在校验并转存资产文件，随后原子写入数据库…')

    try {
      const res = await fetch(`/api/imports/${sessionId}/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: effectiveMode,
          confirmReplace: effectiveMode === 'replace' ? true : undefined,
          conflictPlan: effectiveConflictPlan,
        }),
      })
      const payload = (await res.json().catch(() => null)) as {
        session?: ImportSessionItem
        importedCounts?: Record<string, number>
        reusedAssets?: number
        stagedAssets?: number
        error?: { message?: string }
      } | null

      if (!res.ok || !payload?.session) {
        const msg = payload?.error?.message ?? '导入提交失败'
        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId ? { ...s, status: 'failed', errorMessage: msg } : s,
          ),
        )
        throw new Error(msg)
      }

      setSessions((prev) =>
        prev.map((s) => (s.id === payload.session!.id ? payload.session! : s)),
      )
      const totalRows = Object.values(payload.importedCounts ?? {}).reduce((a, b) => a + b, 0)
      setImportSuccess(
        `导入完成！共写入/更新 ${totalRows} 条业务记录，转存 ${payload.stagedAssets ?? 0} 个媒体文件，复用 ${payload.reusedAssets ?? 0} 个已有文件。`,
      )
      setPreflight(null)
      setSelectedFile(null)
    } catch (err) {
      setImportError((err as Error)?.message ?? '导入提交失败，可点击重试继续')
    } finally {
      setImportBusy(false)
      setImportStage(null)
    }
  }

  async function handleCancelSession(sessionId: string) {
    const res = await fetch(`/api/imports/${sessionId}`, { method: 'DELETE' })
    if (res.ok) {
      const data = (await res.json()) as { session: ImportSessionItem }
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? data.session : s)))
      if (preflight?.session.id === sessionId) {
        setPreflight(null)
      }
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-6 xl:grid-cols-2">
        {/* Card 1: System Lossless Migration (.daydock.zip) */}
        <section className="flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <FileArchive className="h-4 w-4 text-[var(--accent)]" />
                  <h2 className="text-sm font-semibold">系统无损迁移包（.daydock.zip）</h2>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  用于本地开源模式与云端个人模式之间的完整无损迁入/迁出。自动完成账户 Owner ID 重映射与全部 19 张业务表及媒体文件校验，严格排除登录会话、PAT 密钥与 OAuth 令牌。
                </p>
              </div>
              <span className="shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                可导回软件
              </span>
            </div>

            {/* Export Actions */}
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
              <h3 className="text-xs font-semibold">导出完整迁移包</h3>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                导出元数据在单个 <code className="font-mono">REPEATABLE READ</code> 只读事务内抓取；二进制录音与 PDF 以无压缩 <code className="font-mono">STORE</code> 存储。
                {props.storageDriver === 'r2' && (
                  <span>
                    {' '}
                    云端大包（&gt; {props.exportThresholdMb} MB 或触发 Serverless 响应上限）将自动切换浏览器直拉 R2 流式写盘。
                  </span>
                )}
              </p>

              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={exportBusy}
                  onClick={() => handleSystemExport(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
                >
                  {exportBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  导出完整 .daydock.zip
                </button>
                <button
                  type="button"
                  disabled={exportBusy}
                  onClick={() => handleSystemExport(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-60"
                >
                  仅导出 JSON 元数据快照（不含媒体，仅作轻量留存）
                </button>
              </div>

              {exportMessage && (
                <p className="mt-2.5 text-xs text-[var(--text-secondary)]">{exportMessage}</p>
              )}
              {exportError && (
                <p className="mt-2.5 text-xs text-[var(--danger)]">{exportError}</p>
              )}
              {showLargeFallbackHint && (
                <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-[var(--text-primary)]">
                  <p className="font-medium">当前浏览器不支持 File System Access API 流式写盘</p>
                  <p className="mt-1 text-[var(--text-secondary)]">
                    当前归档超过 180 MB，建议换用 Chrome / Edge 进行零内存占用流式写盘，或先点击上方「仅导出文稿元数据」快速备份全部结构化记录。
                  </p>
                </div>
              )}
            </div>

            {/* Import Wizard */}
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
              <h3 className="text-xs font-semibold">从 .daydock.zip 导入恢复</h3>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                先上传至隔离暂存区并执行 ZIP 预检与冲突扫描，由你明确确认冲突策略后再执行单事务原子提交。
              </p>

              <div className="mt-3 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-subtle)]">
                    <Upload className="h-3.5 w-3.5" />
                    选择 .daydock.zip 文件
                    <input
                      type="file"
                      accept=".zip,.daydock.zip,application/zip"
                      className="sr-only"
                      onChange={(e) => {
                        setSelectedFile(e.target.files?.[0] ?? null)
                        setPreflight(null)
                        setImportError(null)
                        setImportSuccess(null)
                      }}
                    />
                  </label>
                  {selectedFile && (
                    <span className="text-xs text-[var(--text-secondary)]">
                      {selectedFile.name}（{formatBytes(selectedFile.size)}）
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap gap-3 text-xs">
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="importMode"
                      value="merge"
                      checked={importMode === 'merge'}
                      onChange={() => setImportMode('merge')}
                    />
                    <span>合并导入（Merge，冲突由你逐项/全局决策）</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[var(--danger)]">
                    <input
                      type="radio"
                      name="importMode"
                      value="replace"
                      checked={importMode === 'replace'}
                      onChange={() => setImportMode('replace')}
                    />
                    <span>清空并覆盖当前工作区（Replace）</span>
                  </label>
                </div>

                <button
                  type="button"
                  disabled={!selectedFile || importBusy}
                  onClick={handleUploadAndPreflight}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                >
                  {importBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  上传并执行预检
                </button>

                {importStage && (
                  <p className="text-xs text-[var(--text-secondary)]">{importStage}</p>
                )}
                {importError && (
                  <p className="rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-[var(--danger)]">
                    {importError}
                  </p>
                )}
                {importSuccess && (
                  <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-[var(--success)]">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{importSuccess}</span>
                  </div>
                )}

                {/* Preflight Result & Conflict Resolution */}
                {preflight && (
                  <div className="space-y-3 rounded-lg border border-[var(--accent)]/40 bg-[var(--bg-surface)] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold">预检通过 · 待确认提交</span>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        {formatBytes(preflight.archiveStats.totalArchiveBytes)} ·{' '}
                        {preflight.archiveStats.entryCount} 项
                        {preflight.archiveStats.isZip64 ? ' · ZIP64' : ''}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 text-[11px] sm:grid-cols-3">
                      {Object.entries(preflight.manifest.counts)
                        .filter(([, count]) => count > 0)
                        .map(([key, count]) => (
                          <div
                            key={key}
                            className="flex items-center justify-between rounded bg-[var(--bg-canvas)] px-2 py-1"
                          >
                            <span className="truncate text-[var(--text-secondary)]">{key}</span>
                            <span className="font-mono font-semibold tabular-nums">{count}</span>
                          </div>
                        ))}
                    </div>

                    {importMode === 'merge' && preflight.conflicts.length > 0 && (
                      <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                            检测到 {preflight.conflicts.length} 条记录冲突（绝不静默按时间覆盖）
                          </span>
                          <select
                            aria-label="全局冲突策略"
                            value={defaultResolution}
                            onChange={(e) =>
                              setDefaultResolution(
                                e.target.value as 'keep_local' | 'use_backup',
                              )
                            }
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px]"
                          >
                            <option value="keep_local">默认：保留当前工作区</option>
                            <option value="use_backup">默认：使用备份覆盖</option>
                          </select>
                        </div>

                        <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                          {preflight.conflicts.slice(0, 50).map((c) => {
                            const val = overrides[c.key] ?? defaultResolution
                            return (
                              <div
                                key={c.key}
                                className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px]"
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="truncate font-medium">{c.label}</p>
                                  {c.detail && (
                                    <p className="text-[10px] text-[var(--danger)]">{c.detail}</p>
                                  )}
                                </div>
                                <select
                                  aria-label={`冲突策略：${c.label}`}
                                  value={val}
                                  onChange={(e) =>
                                    setOverrides((prev) => ({
                                      ...prev,
                                      [c.key]: e.target.value as 'keep_local' | 'use_backup',
                                    }))
                                  }
                                  className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px]"
                                >
                                  <option value="keep_local">保留本地</option>
                                  <option value="use_backup">用备份覆盖</option>
                                </select>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )}

                    {importMode === 'replace' && (
                      <div className="space-y-2 rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-xs">
                        <div className="flex items-center gap-1.5 font-semibold text-[var(--danger)]">
                          <ShieldAlert className="h-4 w-4" />
                          危险操作二次确认：将清空当前工作区全部业务数据
                        </div>
                        <label className="flex items-start gap-2 text-[11px] text-[var(--text-secondary)]">
                          <input
                            type="checkbox"
                            checked={replaceAckChecked}
                            onChange={(e) => setReplaceAckChecked(e.target.checked)}
                            className="mt-0.5"
                          />
                          <span>
                            我已确认当前工作区所有投递、简历、面试记录与题库将被此备份完全替换（登录会话与 MCP 密钥不受影响）。
                          </span>
                        </label>
                        <input
                          type="text"
                          value={replaceConfirmPhrase}
                          onChange={(e) => setReplaceConfirmPhrase(e.target.value)}
                          placeholder="请输入 REPLACE 以解锁确认按钮"
                          className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-xs"
                        />
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={importBusy}
                        onClick={() => handleCommitImport(preflight.session.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
                      >
                        确认并原子提交导入
                      </button>
                      <button
                        type="button"
                        disabled={importBusy}
                        onClick={() => handleCancelSession(preflight.session.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                      >
                        <XCircle className="h-3.5 w-3.5" /> 取消并清理暂存
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Card 2: Human-Readable Personal Archive */}
        <section className="flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Archive className="h-4 w-4 text-[var(--accent)]" />
                  <h2 className="text-sm font-semibold">人类可读个人资料归档</h2>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  导出结构清晰的中文文件夹压缩包（<code className="font-mono">DayDock-Archive-YYYYMMDD.zip</code>），面向人类直接阅读与长期离线留存，不依赖本软件即可用任意编辑器或浏览器打开。
                </p>
              </div>
              <span className="shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                仅供阅读留存
              </span>
            </div>

            {/* Plaintext Security Warning */}
            <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div>
                <p className="font-semibold text-amber-800 dark:text-amber-300">
                  明文敏感数据安全提醒
                </p>
                <p className="mt-0.5 leading-relaxed text-[var(--text-secondary)]">
                  归档包内所有简历、面试复盘、逐字稿与背景笔记均为<strong>未加密明文文件</strong>。请妥善加密或离线保存，切勿上传至公开网盘或公共代码仓库。
                </p>
              </div>
            </div>

            {/* Privacy & Size Toggles */}
            <div className="space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
              <h3 className="text-xs font-semibold">归档内容选项</h3>
              <label className="flex items-start gap-2.5 text-xs">
                <input
                  type="checkbox"
                  checked={includeRecordings}
                  onChange={(e) => setIncludeRecordings(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-medium">包含原始面试录音文件</span>
                  <span className="block text-[11px] text-[var(--text-muted)]">
                    默认不勾选以减小体积；无论是否勾选，所有录音的逐字稿 Markdown 与 AI 摘要都会导出。
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 text-xs">
                <input
                  type="checkbox"
                  checked={includeSensitiveNotes}
                  onChange={(e) => setIncludeSensitiveNotes(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-medium">包含高敏感 AI 背景笔记</span>
                  <span className="block text-[11px] text-[var(--text-muted)]">
                    包含薪资底线、涉密口径（<code className="font-mono">confidentiality</code>）以及设置为「不对 AI Agent 可见」的私人笔记。
                  </span>
                </span>
              </label>
            </div>

            {/* Folder Tree Preview */}
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <FolderTree className="h-3.5 w-3.5 text-[var(--accent)]" />
                导出目录结构预览
              </div>
              <pre
                tabIndex={0}
                aria-label="导出目录结构预览"
                className="mt-2.5 overflow-x-auto font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
              >{`DayDock-Archive-YYYYMMDD.zip
├── 00_README.md                  # 安全提醒与离线 HTML 打印 PDF 指南
├── 01_个人资料与AI背景/           # 基础资料、证件照与允许导出的背景笔记
├── 02_简历母版/                  # 上传 PDF 原件 / Markdown + 离线自包含 HTML
├── 03_公司与投递档案/
│   └── <公司名>/<岗位名>/         # JD、状态流转、冻结快照、沟通、笔试、面试与逐字稿
├── 04_通用备考资料/              # 通用备考手册 Markdown
└── 05_全局面试题库/              # 按分类整理的题目、回答与溯源公司标签`}</pre>
            </div>
          </div>

          <div className="mt-4 space-y-2 border-t border-[var(--border-subtle)] pt-4">
            <button
              type="button"
              disabled={readableBusy}
              onClick={handleReadableExport}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              {readableBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              生成并下载个人归档包
            </button>
            {readableMessage && (
              <p className="text-xs text-[var(--text-secondary)]">{readableMessage}</p>
            )}
            {readableError && <p className="text-xs text-[var(--danger)]">{readableError}</p>}
          </div>
        </section>
      </div>

      {/* Recent Import Sessions */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <h2 className="text-sm font-semibold">近期导入会话记录</h2>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">
          支持断点重试失败会话或手动清理未完成的暂存归档（云端 R2 暂存区 24 小时后也会自动回收）。
        </p>

        <div className="mt-3 divide-y divide-[var(--border-subtle)]">
          {sessions.length === 0 ? (
            <p className="py-4 text-xs text-[var(--text-muted)]">暂无系统导入记录。</p>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] font-medium">
                      {s.id.slice(0, 8)}…
                    </span>
                    <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px]">
                      {s.mode === 'replace' ? '清空覆盖' : '合并导入'}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        s.status === 'completed'
                          ? 'bg-emerald-500/10 text-[var(--success)]'
                          : s.status === 'failed'
                            ? 'bg-red-500/10 text-[var(--danger)]'
                            : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {STATUS_LABELS[s.status] ?? s.status}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    创建于 {new Date(s.createdAt).toLocaleString('zh-CN')}
                    {s.errorMessage ? ` · 错误：${s.errorMessage}` : ''}
                  </p>
                </div>

                {s.status !== 'completed' && s.status !== 'cancelled' && (
                  <div className="flex items-center gap-2">
                    {s.status === 'failed' && Boolean(s.manifestJson) && (
                      <button
                        type="button"
                        disabled={importBusy}
                        onClick={() => handleCommitImport(s.id, s)}
                        className="rounded-md border border-[var(--border-subtle)] px-2.5 py-1 text-xs hover:bg-[var(--bg-subtle)]"
                      >
                        断点重试提交
                      </button>
                    )}
                    {(s.status === 'preflight' || (s.status === 'failed' && !s.manifestJson)) && (
                      <button
                        type="button"
                        disabled={importBusy}
                        onClick={() => handleRepreflight(s)}
                        className="rounded-md border border-[var(--border-subtle)] px-2.5 py-1 text-xs hover:bg-[var(--bg-subtle)]"
                      >
                        重新预检
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleCancelSession(s.id)}
                      className="rounded-md border border-[var(--border-subtle)] px-2.5 py-1 text-xs text-[var(--danger)] hover:bg-red-500/10"
                    >
                      取消清理
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  )
}
