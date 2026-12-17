import { PassThrough } from 'node:stream'
import archiver from 'archiver'
import type { AppDb } from '../../db/types'
import { AppError } from '../../lib/errors'
import { sanitizeExportSegment } from '../../lib/http'
import type { ActorContext } from '../auth/types'
import { sanitizeAndScopeCss } from '../resumes/css-sanitizer'
import { renderStandaloneResumeHtml } from '../resumes/renderer'
import type { StorageAdapter } from '../storage/types'
import {
  extractAssetExtension,
  readExportSnapshotData,
  renderSafeSnapshotHtml,
  type ExportSnapshotRawData,
} from './snapshot'

export interface ReadableArchiveOptions {
  includeRecordings?: boolean
  includeSensitiveAiNotes?: boolean
}

export interface ReadableArchiveTextEntry {
  archivePath: string
  content: string
}

export interface ReadableArchiveBinaryRef {
  archivePath: string
  assetId: string
  storageKey: string
  byteSize: number
  originalName: string
}

export interface ReadableArchiveBuildPlan {
  filename: string
  textEntries: ReadableArchiveTextEntry[]
  binaryRefs: ReadableArchiveBinaryRef[]
  summary: {
    textFileCount: number
    binaryFileCount: number
    estimatedTotalBytes: number
    excludedSensitiveNotes: number
    excludedRecordings: number
  }
}

const ARTIFACT_ORIGIN_LABELS: Record<string, string> = {
  actual_submitted_pdf: '实际投递PDF',
  master_uploaded_pdf: '母版自传PDF',
  derived_render_pdf: '系统派生PDF',
}

const STATUS_LABELS: Record<string, string> = {
  saved: '已收藏',
  applied: '已投递',
  screening: '简历筛选',
  written_test: '笔试测评',
  interviewing: '面试中',
  offer: '已拿 Offer',
  offer_accepted: '已接受 Offer',
  offer_declined: '已婉拒 Offer',
  rejected: '未通过',
  withdrawn: '已撤回',
}

const MASTERY_LABELS: Record<string, string> = {
  unseen: '未复习',
  learning: '学习中',
  confident: '较熟练',
  mastered: '已掌握',
}

function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return '—'
  const dt = d instanceof Date ? d : new Date(d)
  if (Number.isNaN(dt.getTime())) return '—'
  return dt.toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
}

function buildArchiveEntries(
  data: ExportSnapshotRawData,
  photoDataUri: string | null,
  options: Required<ReadableArchiveOptions>,
): ReadableArchiveBuildPlan {
  const textEntries: ReadableArchiveTextEntry[] = []
  const binaryRefs: ReadableArchiveBinaryRef[] = []
  const usedPaths = new Set<string>()

  const pushText = (archivePath: string, content: string) => {
    let finalPath = archivePath
    let counter = 2
    while (usedPaths.has(finalPath)) {
      const dot = archivePath.lastIndexOf('.')
      finalPath =
        dot > 0
          ? `${archivePath.slice(0, dot)}_${counter}${archivePath.slice(dot)}`
          : `${archivePath}_${counter}`
      counter += 1
    }
    usedPaths.add(finalPath)
    textEntries.push({ archivePath: finalPath, content })
  }

  const pushBinary = (
    archivePath: string,
    asset: ExportSnapshotRawData['fileAssets'][number] | undefined,
  ) => {
    if (!asset) return
    let finalPath = archivePath
    let counter = 2
    while (usedPaths.has(finalPath)) {
      const dot = archivePath.lastIndexOf('.')
      finalPath =
        dot > 0
          ? `${archivePath.slice(0, dot)}_${counter}${archivePath.slice(dot)}`
          : `${archivePath}_${counter}`
      counter += 1
    }
    usedPaths.add(finalPath)
    binaryRefs.push({
      archivePath: finalPath,
      assetId: asset.id,
      storageKey: asset.storageKey,
      byteSize: asset.byteSize,
      originalName: asset.originalName,
    })
  }

  const assetById = new Map(data.fileAssets.map((a) => [a.id, a]))
  const themeById = new Map(data.resumeThemes.map((t) => [t.id, t]))
  const companyById = new Map(data.companies.map((c) => [c.id, c]))

  // -------------------------------------------------------------------------
  // 01_个人资料与AI背景
  // -------------------------------------------------------------------------
  const profile = data.userProfiles[0]
  if (profile) {
    const lines = [
      '# 个人基础资料',
      '',
      `- **姓名**：${profile.fullName ?? '未填写'}`,
      `- **电话**：${profile.phone ?? '未填写'}`,
      `- **邮箱**：${profile.email ?? '未填写'}`,
      `- **GitHub**：${profile.githubUrl ?? '未填写'}`,
      `- **个人主页**：${profile.websiteUrl ?? '未填写'}`,
      `- **时区**：${profile.timezone}`,
      `- **更新时间**：${fmtDate(profile.updatedAt)}`,
      '',
    ]
    if (profile.educationSummary) {
      lines.push('## 教育背景', '', profile.educationSummary, '')
    }
    if (profile.honorsSummary) {
      lines.push('## 荣誉与奖项', '', profile.honorsSummary, '')
    }
    pushText('01_个人资料与AI背景/个人基础资料.md', lines.join('\n'))

    if (profile.photoAssetId) {
      const photoAsset = assetById.get(profile.photoAssetId)
      if (photoAsset) {
        const ext = extractAssetExtension(photoAsset.originalName)
        pushBinary(`01_个人资料与AI背景/个人照片.${ext}`, photoAsset)
      }
    }
  } else {
    pushText('01_个人资料与AI背景/个人基础资料.md', '# 个人基础资料\n\n尚未填写个人基础资料。\n')
  }

  let excludedSensitiveNotes = 0
  const includedNotes = data.aiContextNotes.filter((note) => {
    const isSensitive = !note.visibleToAgent || note.category === 'confidentiality'
    if (isSensitive && !options.includeSensitiveAiNotes) {
      excludedSensitiveNotes += 1
      return false
    }
    return true
  })

  for (const note of includedNotes) {
    const seg = sanitizeExportSegment(note.title, '背景笔记', note.id)
    const header = [
      `# ${note.title}`,
      '',
      `- **分类**：${note.category}`,
      `- **AI Agent 可见**：${note.visibleToAgent ? '是' : '否（仅本人敏感笔记）'}`,
      `- **归档状态**：${note.isArchived ? '已归档' : '生效中'}`,
      `- **更新时间**：${fmtDate(note.updatedAt)}`,
      '',
      '---',
      '',
      note.contentMd,
      '',
    ].join('\n')
    pushText(`01_个人资料与AI背景/AI背景笔记/${seg}.md`, header)
  }

  // -------------------------------------------------------------------------
  // 02_简历母版
  // -------------------------------------------------------------------------
  for (const resume of data.resumes) {
    const baseName = sanitizeExportSegment(resume.title, '简历母版', resume.id)
    if (resume.sourceType === 'uploaded_pdf') {
      const pdfAsset = resume.pdfAssetId ? assetById.get(resume.pdfAssetId) : undefined
      if (pdfAsset) {
        pushBinary(`02_简历母版/${baseName}.pdf`, pdfAsset)
      }
      const refMd = [
        `# ${resume.title}（上传 PDF 简历文本参考）`,
        '',
        `- **来源类型**：用户上传 PDF`,
        `- **提取状态**：${resume.extractionStatus ?? '未知'}`,
        `- **文本来源**：${resume.textSource ?? '未知'}`,
        `- **更新时间**：${fmtDate(resume.updatedAt)}`,
        '',
        '---',
        '',
        resume.extractedText ?? '（暂无提取文本）',
        '',
      ].join('\n')
      pushText(`02_简历母版/${baseName}_文本参考.md`, refMd)
    } else if (resume.markdownContent) {
      pushText(`02_简历母版/${baseName}.md`, resume.markdownContent)
      const theme = resume.themeId ? themeById.get(resume.themeId) : undefined
      let safeCss = ''
      if (theme?.scopedCss) {
        try {
          safeCss = sanitizeAndScopeCss(theme.scopedCss).css
        } catch {
          safeCss = ''
        }
      }
      const rendered = renderStandaloneResumeHtml(resume.markdownContent, {
        title: resume.title,
        tokens: theme?.tokensJson,
        scopedCss: safeCss,
        selectedIntent: resume.intents[0] ?? null,
        photoDataUri,
      })
      pushText(`02_简历母版/${baseName}.html`, rendered.html)
    }
  }

  // -------------------------------------------------------------------------
  // 03_公司与投递档案
  // -------------------------------------------------------------------------
  const appsByCompany = new Map<string, ExportSnapshotRawData['applications']>()
  for (const app of data.applications) {
    const list = appsByCompany.get(app.companyId) ?? []
    list.push(app)
    appsByCompany.set(app.companyId, list)
  }

  const eventsByApp = new Map<string, ExportSnapshotRawData['applicationStatusEvents']>()
  for (const ev of data.applicationStatusEvents) {
    const list = eventsByApp.get(ev.applicationId) ?? []
    list.push(ev)
    eventsByApp.set(ev.applicationId, list)
  }

  const snapshotsByApp = new Map<string, ExportSnapshotRawData['resumeSnapshots']>()
  for (const snap of data.resumeSnapshots) {
    const list = snapshotsByApp.get(snap.applicationId) ?? []
    list.push(snap)
    snapshotsByApp.set(snap.applicationId, list)
  }

  const artifactsBySnap = new Map<string, ExportSnapshotRawData['resumeSnapshotArtifacts']>()
  for (const art of data.resumeSnapshotArtifacts) {
    const list = artifactsBySnap.get(art.snapshotId) ?? []
    list.push(art)
    artifactsBySnap.set(art.snapshotId, list)
  }

  const commsByApp = new Map<string, ExportSnapshotRawData['communications']>()
  for (const comm of data.communications) {
    const list = commsByApp.get(comm.applicationId) ?? []
    list.push(comm)
    commsByApp.set(comm.applicationId, list)
  }

  const commAssetsByComm = new Map<string, string[]>()
  for (const ca of data.communicationAssets) {
    const list = commAssetsByComm.get(ca.communicationId) ?? []
    list.push(ca.assetId)
    commAssetsByComm.set(ca.communicationId, list)
  }

  const assessmentsByApp = new Map<string, ExportSnapshotRawData['assessments']>()
  for (const asmt of data.assessments) {
    const list = assessmentsByApp.get(asmt.applicationId) ?? []
    list.push(asmt)
    assessmentsByApp.set(asmt.applicationId, list)
  }

  const assessmentAssetsByAsmt = new Map<string, string[]>()
  for (const aa of data.assessmentAssets) {
    const list = assessmentAssetsByAsmt.get(aa.assessmentId) ?? []
    list.push(aa.assetId)
    assessmentAssetsByAsmt.set(aa.assessmentId, list)
  }

  const interviewsByApp = new Map<string, ExportSnapshotRawData['interviews']>()
  for (const iv of data.interviews) {
    const list = interviewsByApp.get(iv.applicationId) ?? []
    list.push(iv)
    interviewsByApp.set(iv.applicationId, list)
  }

  const recordingsByInterview = new Map<string, ExportSnapshotRawData['recordings']>()
  const unassignedRecordings: ExportSnapshotRawData['recordings'] = []
  for (const rec of data.recordings) {
    if (rec.interviewId) {
      const list = recordingsByInterview.get(rec.interviewId) ?? []
      list.push(rec)
      recordingsByInterview.set(rec.interviewId, list)
    } else {
      unassignedRecordings.push(rec)
    }
  }

  const prepByCompany = new Map<string, ExportSnapshotRawData['prepMaterials']>()
  const prepByApp = new Map<string, ExportSnapshotRawData['prepMaterials']>()
  const generalPreps: ExportSnapshotRawData['prepMaterials'] = []
  for (const prep of data.prepMaterials) {
    if (prep.scope === 'application' && prep.applicationId) {
      const list = prepByApp.get(prep.applicationId) ?? []
      list.push(prep)
      prepByApp.set(prep.applicationId, list)
    } else if (prep.scope === 'company' && prep.companyId) {
      const list = prepByCompany.get(prep.companyId) ?? []
      list.push(prep)
      prepByCompany.set(prep.companyId, list)
    } else {
      generalPreps.push(prep)
    }
  }

  let excludedRecordings = 0

  for (const company of data.companies) {
    const companyDir = `03_公司与投递档案/${sanitizeExportSegment(company.name, '公司', company.id)}`
    const companyMd = [
      `# ${company.name}`,
      '',
      `- **行业**：${company.industry ?? '—'}`,
      `- **规模**：${company.size ?? '—'}`,
      `- **城市**：${company.city ?? '—'}`,
      `- **官网**：${company.website ?? '—'}`,
      `- **标签**：${company.tags.length > 0 ? company.tags.join('、') : '—'}`,
      `- **归档状态**：${company.isArchived ? '已归档' : '活跃'}`,
      '',
      '## 备注',
      '',
      company.notesMd || '（无备注）',
      '',
    ].join('\n')
    pushText(`${companyDir}/公司信息.md`, companyMd)

    for (const prep of prepByCompany.get(company.id) ?? []) {
      const prepSeg = sanitizeExportSegment(prep.title, '备考资料', prep.id)
      pushText(
        `${companyDir}/公司备考资料/${prepSeg}.md`,
        `# ${prep.title}\n\n- **类型**：${prep.kind}\n- **来源**：${prep.generatedByAgent ? 'AI Agent 生成' : '手动编写'}\n- **更新时间**：${fmtDate(prep.updatedAt)}\n\n---\n\n${prep.contentMd}\n`,
      )
    }

    for (const app of appsByCompany.get(company.id) ?? []) {
      const appDir = `${companyDir}/${sanitizeExportSegment(app.roleTitle, '投递岗位', app.id)}`
      const statusEvents = (eventsByApp.get(app.id) ?? [])
        .slice()
        .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())

      const timelineLines =
        statusEvents.length > 0
          ? statusEvents.map(
              (ev) =>
                `- ${fmtDate(ev.occurredAt)}：${ev.fromStatus ? `${STATUS_LABELS[ev.fromStatus] ?? ev.fromStatus} → ` : ''}${STATUS_LABELS[ev.toStatus] ?? ev.toStatus}${ev.note ? `（${ev.note}）` : ''}`,
            )
          : ['- 暂无状态流转记录']

      const appMd = [
        `# ${company.name} — ${app.roleTitle}`,
        '',
        `- **当前状态**：${STATUS_LABELS[app.status] ?? app.status}`,
        `- **投递渠道**：${app.channel ?? '—'}`,
        `- **薪资范围**：${app.salaryRange ?? '—'}`,
        `- **投递时间**：${fmtDate(app.appliedAt)}`,
        `- **更新时间**：${fmtDate(app.updatedAt)}`,
        '',
        '## 状态流转记录',
        '',
        ...timelineLines,
        '',
        '## 岗位 JD',
        '',
        app.jdRawMd || '（未填写 JD）',
        '',
        '## 个人备注',
        '',
        app.notesMd || '（无备注）',
        '',
      ].join('\n')
      pushText(`${appDir}/岗位信息与JD.md`, appMd)

      // Resume Snapshots & Artifacts
      const appSnaps = (snapshotsByApp.get(app.id) ?? [])
        .slice()
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      for (const snap of appSnaps) {
        const snapSeg = sanitizeExportSegment(
          `${snap.isActive ? '当前_' : '历史_'}${snap.label}`,
          '投递快照',
          snap.id,
        )
        const snapPrefix = `${appDir}/投递冻结简历快照/${snapSeg}`
        if (snap.markdownSnapshot) {
          pushText(`${snapPrefix}.md`, snap.markdownSnapshot)
        }
        if (snap.sourceType === 'markdown' && snap.markdownSnapshot) {
          const safeSnapHtml = renderSafeSnapshotHtml({
            id: snap.id,
            applicationId: snap.applicationId,
            sourceResumeId: snap.sourceResumeId,
            supersedesSnapshotId: snap.supersedesSnapshotId,
            sourceType: 'markdown',
            label: snap.label,
            intentSelected: snap.intentSelected,
            markdownSnapshot: snap.markdownSnapshot,
            themeSnapshotJson: (snap.themeSnapshotJson as Record<string, unknown> | null) ?? null,
            htmlSnapshot: null,
            extractedTextSnapshot: snap.extractedTextSnapshot,
            extractionStatus: null,
            textSource: null,
            isActive: snap.isActive,
            correctionReason: snap.correctionReason,
            createdAt: snap.createdAt,
          })
          if (safeSnapHtml) {
            pushText(`${snapPrefix}.html`, safeSnapHtml)
          }
        }
        if (snap.extractedTextSnapshot) {
          pushText(`${snapPrefix}_文本.md`, snap.extractedTextSnapshot)
        }
        for (const art of artifactsBySnap.get(snap.id) ?? []) {
          const asset = assetById.get(art.assetId)
          if (asset) {
            const originLabel = ARTIFACT_ORIGIN_LABELS[art.artifactOrigin] ?? art.artifactOrigin
            const ext = extractAssetExtension(asset.originalName)
            pushBinary(
              `${snapPrefix}_${sanitizeExportSegment(originLabel, 'PDF')}_${art.id.slice(0, 8)}.${ext}`,
              asset,
            )
          }
        }
      }

      // Communications
      const appComms = (commsByApp.get(app.id) ?? [])
        .slice()
        .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
      if (appComms.length > 0) {
        const commBlocks = appComms.map((c, idx) => {
          const attIds = commAssetsByComm.get(c.id) ?? []
          for (const assetId of attIds) {
            const asset = assetById.get(assetId)
            if (asset) {
              const ext = extractAssetExtension(asset.originalName)
              pushBinary(
                `${appDir}/沟通附件/${sanitizeExportSegment(asset.originalName.replace(/\.[^.]+$/, ''), '附件', asset.id)}.${ext}`,
                asset,
              )
            }
          }
          return [
            `## ${idx + 1}. ${fmtDate(c.occurredAt)} · ${c.channel}`,
            `- **联系人**：${c.contactName ?? '—'}（${c.contactRole ?? '—'}）`,
            `- **附件数**：${attIds.length}`,
            '',
            c.summaryMd,
            '',
          ].join('\n')
        })
        pushText(`${appDir}/沟通记录.md`, `# 沟通记录\n\n${commBlocks.join('\n---\n\n')}`)
      }

      // Assessments
      const appAssessments = assessmentsByApp.get(app.id) ?? []
      for (const asmt of appAssessments) {
        const asmtSeg = sanitizeExportSegment(`${asmt.kind}_${asmt.platform ?? '测评'}`, '笔试测评', asmt.id)
        const asmtMd = [
          `# 笔试 / 测评：${asmt.kind}`,
          '',
          `- **平台**：${asmt.platform ?? '—'}`,
          `- **时间**：${fmtDate(asmt.takenAt)}`,
          `- **结果**：${asmt.outcome ?? '—'}`,
          `- **代码仓库**：${asmt.repoUrl ?? '—'}`,
          '',
          '## 题目说明',
          '',
          asmt.promptMd || '（无）',
          '',
          '## 作答记录',
          '',
          asmt.submissionMd || '（无）',
          '',
          '## 复盘总结',
          '',
          asmt.reviewMd || '（无）',
          '',
        ].join('\n')
        pushText(`${appDir}/笔试与测评/${asmtSeg}.md`, asmtMd)

        for (const assetId of assessmentAssetsByAsmt.get(asmt.id) ?? []) {
          const asset = assetById.get(assetId)
          if (asset) {
            const ext = extractAssetExtension(asset.originalName)
            pushBinary(
              `${appDir}/笔试与测评/附件/${sanitizeExportSegment(asset.originalName.replace(/\.[^.]+$/, ''), '附件', asset.id)}.${ext}`,
              asset,
            )
          }
        }
      }

      // Interviews & Bound Recordings
      const appInterviews = (interviewsByApp.get(app.id) ?? [])
        .slice()
        .sort((a, b) => a.roundNumber - b.roundNumber)
      for (const iv of appInterviews) {
        const ivDir = `${appDir}/面试记录/${sanitizeExportSegment(`第${iv.roundNumber}轮_${iv.roundName}`, '面试轮次', iv.id)}`
        const qaItems = Array.isArray(iv.qaItemsJson)
          ? (iv.qaItemsJson as Array<Record<string, unknown>>)
          : []
        const qaSection =
          qaItems.length > 0
            ? qaItems
                .map(
                  (qa, idx) =>
                    `### Q${idx + 1}. ${String(qa.question ?? qa.q ?? '未命名问题')}\n\n${String(qa.answer ?? qa.a ?? '（未记录回答）')}\n`,
                )
                .join('\n')
            : '（暂无结构化 Q&A 拆解）\n'

        const ivMd = [
          `# 第 ${iv.roundNumber} 轮：${iv.roundName}`,
          '',
          `- **面试时间**：${fmtDate(iv.scheduledAt)}`,
          `- **形式**：${iv.format ?? '—'}`,
          `- **面试官信息**：${iv.interviewerInfo ?? '—'}`,
          `- **自评打分**：${iv.rating !== null ? `${iv.rating} / 5` : '—'}`,
          `- **结果**：${iv.outcome ?? '—'}`,
          '',
          '## 面试笔记',
          '',
          iv.notesMd || '（无）',
          '',
          '## 面试问答拆解',
          '',
          qaSection,
          '## 复盘反思',
          '',
          iv.reflectionMd || '（无）',
          '',
        ].join('\n')
        pushText(`${ivDir}/面试复盘与问答.md`, ivMd)

        for (const rec of recordingsByInterview.get(iv.id) ?? []) {
          const recSeg = sanitizeExportSegment(rec.title, '面试录音', rec.id)
          const recMd = [
            `# 录音逐字稿：${rec.title}`,
            '',
            `- **录制时间**：${fmtDate(rec.recordedAt)}`,
            `- **时长（秒）**：${rec.durationSec ?? '—'}`,
            `- **逐字稿修订号**：v${rec.transcriptRevision}`,
            '',
            '## AI 摘要',
            '',
            rec.aiSummaryMd || '（无）',
            '',
            '## 逐字稿正文',
            '',
            rec.transcriptMd || '（暂无逐字稿）',
            '',
          ].join('\n')
          pushText(`${ivDir}/${recSeg}_逐字稿.md`, recMd)

          if (options.includeRecordings) {
            const audioAsset = assetById.get(rec.assetId)
            if (audioAsset) {
              const ext = extractAssetExtension(audioAsset.originalName)
              pushBinary(`${ivDir}/${recSeg}.${ext}`, audioAsset)
            }
          } else {
            excludedRecordings += 1
          }
        }
      }

      // Application-scoped prep materials
      for (const prep of prepByApp.get(app.id) ?? []) {
        const prepSeg = sanitizeExportSegment(prep.title, '备考资料', prep.id)
        pushText(
          `${appDir}/岗位备考资料/${prepSeg}.md`,
          `# ${prep.title}\n\n- **类型**：${prep.kind}\n- **来源**：${prep.generatedByAgent ? 'AI Agent 生成' : '手动编写'}\n- **更新时间**：${fmtDate(prep.updatedAt)}\n\n---\n\n${prep.contentMd}\n`,
        )
      }
    }
  }

  // Unassigned recordings
  for (const rec of unassignedRecordings) {
    const recSeg = sanitizeExportSegment(rec.title, '未关联录音', rec.id)
    pushText(
      `03_公司与投递档案/未关联面试的录音/${recSeg}_逐字稿.md`,
      `# ${rec.title}\n\n- **录制时间**：${fmtDate(rec.recordedAt)}\n- **时长（秒）**：${rec.durationSec ?? '—'}\n\n## AI 摘要\n\n${rec.aiSummaryMd || '（无）'}\n\n## 逐字稿正文\n\n${rec.transcriptMd || '（暂无逐字稿）'}\n`,
    )
    if (options.includeRecordings) {
      const audioAsset = assetById.get(rec.assetId)
      if (audioAsset) {
        const ext = extractAssetExtension(audioAsset.originalName)
        pushBinary(`03_公司与投递档案/未关联面试的录音/${recSeg}.${ext}`, audioAsset)
      }
    } else {
      excludedRecordings += 1
    }
  }

  // -------------------------------------------------------------------------
  // 04_通用备考资料
  // -------------------------------------------------------------------------
  for (const prep of generalPreps) {
    const prepSeg = sanitizeExportSegment(prep.title, '通用备考资料', prep.id)
    pushText(
      `04_通用备考资料/${prepSeg}.md`,
      `# ${prep.title}\n\n- **类型**：${prep.kind}\n- **来源**：${prep.generatedByAgent ? 'AI Agent 生成' : '手动编写'}\n- **标签**：${prep.tags.join('、') || '—'}\n- **更新时间**：${fmtDate(prep.updatedAt)}\n\n---\n\n${prep.contentMd}\n`,
    )
  }

  // -------------------------------------------------------------------------
  // 05_全局面试题库
  // -------------------------------------------------------------------------
  const occurrencesByQuestion = new Map<string, ExportSnapshotRawData['questionOccurrences']>()
  for (const occ of data.questionOccurrences) {
    const list = occurrencesByQuestion.get(occ.questionId) ?? []
    list.push(occ)
    occurrencesByQuestion.set(occ.questionId, list)
  }

  const questionsByCategory = new Map<string, ExportSnapshotRawData['questionBank']>()
  for (const q of data.questionBank) {
    const cat = q.category || 'general'
    const list = questionsByCategory.get(cat) ?? []
    list.push(q)
    questionsByCategory.set(cat, list)
  }

  const overviewBlocks: string[] = [
    '# 全局面试题库总览',
    '',
    `共收录 **${data.questionBank.length}** 道题目，覆盖 **${questionsByCategory.size}** 个分类。`,
    '',
  ]

  for (const [category, qList] of questionsByCategory.entries()) {
    const catBlocks: string[] = [`# 题库分类：${category}`, '']
    overviewBlocks.push(`## ${category}（${qList.length} 题）`, '')

    for (let i = 0; i < qList.length; i += 1) {
      const q = qList[i]!
      const occs = occurrencesByQuestion.get(q.id) ?? []
      const companyNames = Array.from(
        new Set(
          occs
            .map((o) => (o.companyId ? companyById.get(o.companyId)?.name : null))
            .filter((name): name is string => Boolean(name)),
        ),
      )

      const qMd = [
        `### ${i + 1}. ${q.questionMd.split('\n')[0]?.slice(0, 120) ?? '面试题'}`,
        '',
        `- **难度**：${q.difficulty} · **掌握度**：${MASTERY_LABELS[q.mastery] ?? q.mastery} · **出现次数**：${occs.length}`,
        `- **标签**：${q.tags.join('、') || '—'}`,
        `- **溯源公司**：${companyNames.join('、') || '—'}`,
        '',
        '**题目正文**：',
        '',
        q.questionMd,
        '',
        '**参考回答**：',
        '',
        q.answerMd || '（待补充）',
        '',
        ...(q.followUpsMd ? ['**常见追问**：', '', q.followUpsMd, ''] : []),
        '---',
        '',
      ].join('\n')

      catBlocks.push(qMd)
      overviewBlocks.push(qMd)
    }

    pushText(`05_全局面试题库/${sanitizeExportSegment(category, '题库分类')}.md`, catBlocks.join('\n'))
  }
  pushText('05_全局面试题库/题库总览.md', overviewBlocks.join('\n'))

  // -------------------------------------------------------------------------
  // 00_README.md (added last so we know exact exclusion counts)
  // -------------------------------------------------------------------------
  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  const readmeContent = [
    '# DayDock 个人面试资料归档',
    '',
    '> ⚠️ **明文安全提醒**：本归档包内包含你的个人简历、面试笔记与求职记录，均为**未加密明文文件**。请勿上传至公开网盘或公共代码仓库，建议加密压缩或仅离线妥善保管。',
    '',
    '## 导出摘要',
    '',
    `- **导出时间**：${new Date().toISOString()}`,
    `- **包含原始录音文件**：${options.includeRecordings ? '是' : `否（已跳过 ${excludedRecordings} 条音频原文件，逐字稿文本已保留）`}`,
    `- **包含高敏感 AI 背景笔记**：${options.includeSensitiveAiNotes ? '是' : `否（已排除 ${excludedSensitiveNotes} 条未对 Agent 公开或涉密类笔记）`}`,
    `- **说明**：本压缩包面向人类直接阅读与长期离线留存，**不可用于系统无损导入**。如需在本地与云端间无损迁移，请使用设置页中的「系统无损迁移包（.daydock.zip）」。`,
    '',
    '## 目录结构',
    '',
    '- `01_个人资料与AI背景/`：个人基础资料与允许导出的 AI 背景笔记',
    '- `02_简历母版/`：自传 PDF 原件及 Markdown 简历源码与离线自包含 HTML',
    '- `03_公司与投递档案/`：按「公司 / 岗位」整理的 JD、状态流转、投递冻结快照、沟通记录、笔试、面试复盘、逐字稿及备考资料',
    '- `04_通用备考资料/`：不绑定具体公司/岗位的通用备考手册',
    '- `05_全局面试题库/`：按分类整理的高频面试题、参考回答与溯源公司标签',
    '',
    '## 如何将离线 HTML 简历另存为 A4 PDF',
    '',
    '1. 用任意现代浏览器（Chrome / Edge / Safari / Firefox）打开 `02_简历母版/` 或投递快照目录中的 `.html` 文件；',
    '2. 按 `Ctrl+P`（macOS 为 `Cmd+P`）打开打印对话框；',
    '3. 目标打印机选择「另存为 PDF」，纸张选择 **A4**，勾选「背景图形」，边距选择「无」即可导出完美 A4 简历 PDF。',
    '',
  ].join('\n')

  textEntries.unshift({ archivePath: '00_README.md', content: readmeContent })

  const textBytes = textEntries.reduce((acc, e) => acc + Buffer.byteLength(e.content, 'utf8'), 0)
  const binaryBytes = binaryRefs.reduce((acc, b) => acc + b.byteSize, 0)

  return {
    filename: `DayDock-Archive-${dateTag}.zip`,
    textEntries,
    binaryRefs,
    summary: {
      textFileCount: textEntries.length,
      binaryFileCount: binaryRefs.length,
      estimatedTotalBytes: textBytes + binaryBytes,
      excludedSensitiveNotes,
      excludedRecordings,
    },
  }
}

async function resolveProfilePhotoDataUri(
  data: ExportSnapshotRawData,
  storage: StorageAdapter,
): Promise<string | null> {
  const photoId = data.userProfiles[0]?.photoAssetId
  if (!photoId) return null
  const photoAsset = data.fileAssets.find((a) => a.id === photoId)
  if (!photoAsset) return null
  const allowedMimes = new Set(['image/png', 'image/jpeg', 'image/webp'])
  if (!allowedMimes.has(photoAsset.mimeType) || photoAsset.byteSize > 5 * 1024 * 1024) {
    return null
  }
  try {
    const buf = await storage.getBuffer(photoAsset.storageKey)
    return `data:${photoAsset.mimeType};base64,${buf.toString('base64')}`
  } catch {
    return null
  }
}

/**
 * Builds the human-readable archive plan (with optional short-lived download URLs for browser streaming).
 */
export async function buildReadableArchivePlan(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  rawOptions: ReadableArchiveOptions = {},
) {
  const options: Required<ReadableArchiveOptions> = {
    includeRecordings: Boolean(rawOptions.includeRecordings),
    includeSensitiveAiNotes: Boolean(rawOptions.includeSensitiveAiNotes),
  }

  const data = await readExportSnapshotData(db, actor)
  const photoDataUri = await resolveProfilePhotoDataUri(data, storage)
  const plan = buildArchiveEntries(data, photoDataUri, options)

  const binaryDownloads = await Promise.all(
    plan.binaryRefs.map(async (ref) => ({
      archivePath: ref.archivePath,
      assetId: ref.assetId,
      byteSize: ref.byteSize,
      downloadUrl:
        storage.driver === 'r2'
          ? await storage.presignGet(ref.storageKey, {
              expiresInSeconds: 900,
              disposition: 'attachment',
              filename: ref.originalName,
            })
          : `/api/assets/${ref.assetId}/stream?download=1`,
    })),
  )

  return {
    filename: plan.filename,
    summary: plan.summary,
    textEntries: plan.textEntries,
    binaryDownloads,
    storageDriver: storage.driver,
    recommendClientStreaming:
      storage.driver === 'r2' && plan.summary.estimatedTotalBytes > 3_500_000,
  }
}

/**
 * Streams a complete human-readable `DayDock-Archive-YYYYMMDD.zip`.
 * Binary files (PDF/audio/images) use STORE (uncompressed); text/MD/HTML use DEFLATE level 6.
 */
export async function createReadableArchiveStream(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  rawOptions: ReadableArchiveOptions = {},
): Promise<{
  stream: ReadableStream<Uint8Array>
  filename: string
  summary: ReadableArchiveBuildPlan['summary']
}> {
  const options: Required<ReadableArchiveOptions> = {
    includeRecordings: Boolean(rawOptions.includeRecordings),
    includeSensitiveAiNotes: Boolean(rawOptions.includeSensitiveAiNotes),
  }

  const data = await readExportSnapshotData(db, actor)
  const photoDataUri = await resolveProfilePhotoDataUri(data, storage)
  const plan = buildArchiveEntries(data, photoDataUri, options)

  if (storage.driver === 'r2' && plan.summary.estimatedTotalBytes > 4_000_000) {
    throw new AppError(
      413,
      'USE_CLIENT_STREAMING',
      'Readable archive exceeds cloud synchronous response limit; use ?mode=plan with browser streaming.',
    )
  }

  let closed = false
  const passThrough = new PassThrough()
  const archive = archiver('zip', { zlib: { level: 6 } })
  archive.on('error', (err) => {
    if (!closed) {
      passThrough.destroy(err)
    }
  })
  archive.pipe(passThrough)
  const webStream = new ReadableStream<Uint8Array>({
    start(controller) {
      passThrough.on('data', (chunk: Buffer) => {
        if (!closed) {
          controller.enqueue(new Uint8Array(chunk))
        }
      })
      passThrough.on('end', () => {
        if (!closed) {
          closed = true
          controller.close()
        }
      })
      passThrough.on('error', (err) => {
        if (!closed) {
          closed = true
          controller.error(err)
        }
      })
    },
    cancel() {
      closed = true
      passThrough.removeAllListeners()
      passThrough.on('error', () => {})
      archive.abort()
      passThrough.destroy()
    },
  })

  // Pump entries sequentially so at most ONE binary asset is in RAM at a time
  void (async () => {
    try {
      for (const entry of plan.textEntries) {
        if (closed) return
        archive.append(entry.content, { name: entry.archivePath })
      }
      for (const ref of plan.binaryRefs) {
        if (closed) return
        try {
          const buf = await storage.getBuffer(ref.storageKey)
          if (closed) return
          archive.append(buf, { name: ref.archivePath, store: true })
        } catch {
          // Never block human-readable export if a single optional storage blob is missing
        }
      }
      if (!closed) {
        await archive.finalize()
      }
    } catch (err) {
      if (!closed) {
        passThrough.destroy(err as Error)
      }
    }
  })()

  return {
    stream: webStream,
    filename: plan.filename,
    summary: plan.summary,
  }
}

/**
 * Buffers the human-readable archive into a Uint8Array (for unit/integration tests).
 */
export async function exportReadableArchiveBuffer(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  options: ReadableArchiveOptions = {},
): Promise<{
  zipBytes: Uint8Array
  filename: string
  summary: ReadableArchiveBuildPlan['summary']
}> {
  const { stream, filename, summary } = await createReadableArchiveStream(
    db,
    storage,
    actor,
    options,
  )
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) chunks.push(value)
  }
  return {
    zipBytes: new Uint8Array(Buffer.concat(chunks)),
    filename,
    summary,
  }
}
