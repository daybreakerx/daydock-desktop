import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, ilike, lt, or } from 'drizzle-orm'
import { z } from 'zod'
import { readAppEnv } from '@/config/env'
import type { AppDb } from '@/db/client'
import {
  applications,
  applicationStatusEvents,
  APPLICATION_STATUSES,
  companies,
  prepMaterials,
  questionBank,
  recordings,
  resumes,
} from '@/db/schema'
import { AppError } from '@/lib/errors'
import { escapeLikePattern } from '@/lib/http'
import { requireScope } from '@/modules/auth/service'
import type { ActorContext, McpScope } from '@/modules/auth/types'
import { withMcpIdempotency } from './idempotency'

export interface McpToolAnnotations {
  readOnlyHint: boolean
  destructiveHint: boolean
  idempotentHint: boolean
  openWorldHint: false
}

export interface McpToolDefinition<TInput extends z.ZodObject<z.ZodRawShape> = z.ZodObject<z.ZodRawShape>> {
  name: string
  title: string
  description: string
  requiredScope: McpScope
  annotations: McpToolAnnotations
  inputSchema: TInput
  handler: (db: AppDb, actor: ActorContext, input: z.infer<TInput>) => Promise<unknown>
}

const getWorkspaceStatusInput = z.strictObject({})

const listCompaniesInput = z.strictObject({
  q: z.string().max(120).optional(),
  includeArchived: z.boolean().optional(),
  cursor: z.string().datetime().optional(),
  limit: z.number().int().min(1).max(50).optional(),
})

const upsertCompanyInput = z.strictObject({
  id: z.string().uuid().optional(),
  name: z.string().min(1).max(160),
  industry: z.string().max(120).optional(),
  size: z.string().max(80).optional(),
  city: z.string().max(80).optional(),
  website: z.string().url().max(500).optional(),
  tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  notesMd: z.string().max(100_000).optional(),
  expectedVersion: z.number().int().positive().optional(),
  idempotencyKey: z.string().min(1).max(120).optional(),
})

const listApplicationsInput = z.strictObject({
  companyId: z.string().uuid().optional(),
  status: z.enum(APPLICATION_STATUSES).optional(),
  q: z.string().max(120).optional(),
  includeArchived: z.boolean().optional(),
  cursor: z.string().datetime().optional(),
  limit: z.number().int().min(1).max(50).optional(),
})

const createApplicationInput = z.strictObject({
  companyId: z.string().uuid(),
  roleTitle: z.string().min(1).max(160),
  status: z.enum(APPLICATION_STATUSES).optional(),
  channel: z.string().max(80).optional(),
  salaryRange: z.string().max(80).optional(),
  appliedAt: z.string().datetime().optional(),
  jdRawMd: z.string().max(120_000).optional(),
  notesMd: z.string().max(100_000).optional(),
  idempotencyKey: z.string().min(1).max(120).optional(),
})

export const MCP_TOOL_REGISTRY: readonly McpToolDefinition[] = [
  {
    name: 'get_workspace_status',
    title: 'Get Workspace Status',
    description:
      'Returns InterviewHub workspace overview, runtime mode, active actor scopes, and live record counts.',
    requiredScope: 'mcp:read',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: getWorkspaceStatusInput,
    async handler(db, actor) {
      const env = readAppEnv()
      const [
        [companyCount],
        [appCount],
        [resumeCount],
        [prepCount],
        [questionCount],
        [recordingCount],
      ] = await Promise.all([
        db
          .select({ value: count() })
          .from(companies)
          .where(and(eq(companies.userId, actor.userId), eq(companies.isArchived, false))),
        db
          .select({ value: count() })
          .from(applications)
          .where(and(eq(applications.userId, actor.userId), eq(applications.isArchived, false))),
        db
          .select({ value: count() })
          .from(resumes)
          .where(and(eq(resumes.userId, actor.userId), eq(resumes.isArchived, false))),
        db
          .select({ value: count() })
          .from(prepMaterials)
          .where(and(eq(prepMaterials.userId, actor.userId), eq(prepMaterials.isArchived, false))),
        db
          .select({ value: count() })
          .from(questionBank)
          .where(and(eq(questionBank.userId, actor.userId), eq(questionBank.isArchived, false))),
        db
          .select({ value: count() })
          .from(recordings)
          .where(and(eq(recordings.userId, actor.userId), eq(recordings.isArchived, false))),
      ])

      return {
        workspace: 'InterviewHub',
        runtimeMode: env.RUNTIME_MODE,
        dbDriver: env.DB_DRIVER,
        authType: actor.authType,
        scopes: actor.scopes,
        counts: {
          companies: companyCount?.value ?? 0,
          applications: appCount?.value ?? 0,
          resumes: resumeCount?.value ?? 0,
          prepMaterials: prepCount?.value ?? 0,
          questions: questionCount?.value ?? 0,
          recordings: recordingCount?.value ?? 0,
        },
      }
    },
  },
  {
    name: 'list_companies',
    title: 'List Companies',
    description:
      'Lists companies in the workspace with cursor pagination and optional keyword search.',
    requiredScope: 'mcp:read',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: listCompaniesInput,
    async handler(db, actor, rawInput) {
      const input = listCompaniesInput.parse(rawInput)
      const limit = input.limit ?? 20
      const conditions = [eq(companies.userId, actor.userId)]

      if (!input.includeArchived) {
        conditions.push(eq(companies.isArchived, false))
      }
      if (input.cursor) {
        conditions.push(lt(companies.updatedAt, new Date(input.cursor)))
      }
      if (input.q?.trim()) {
        const pattern = `%${escapeLikePattern(input.q.trim())}%`
        const searchCond = or(
          ilike(companies.name, pattern),
          ilike(companies.industry, pattern),
          ilike(companies.city, pattern),
        )
        if (searchCond) conditions.push(searchCond)
      }

      const rows = await db
        .select({
          id: companies.id,
          name: companies.name,
          industry: companies.industry,
          size: companies.size,
          city: companies.city,
          website: companies.website,
          tags: companies.tags,
          isArchived: companies.isArchived,
          version: companies.version,
          updatedAt: companies.updatedAt,
        })
        .from(companies)
        .where(and(...conditions))
        .orderBy(desc(companies.updatedAt), desc(companies.id))
        .limit(limit + 1)

      const hasMore = rows.length > limit
      const items = hasMore ? rows.slice(0, limit) : rows
      const nextCursor = hasMore ? items[items.length - 1]?.updatedAt.toISOString() ?? null : null

      return {
        items: items.map((item) => ({
          ...item,
          updatedAt: item.updatedAt.toISOString(),
        })),
        nextCursor,
        hasMore,
      }
    },
  },
  {
    name: 'upsert_company',
    title: 'Create or Update Company',
    description:
      'Creates a new company or updates an existing company with integer expectedVersion optimistic locking and optional idempotencyKey.',
    requiredScope: 'mcp:write',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: upsertCompanyInput,
    async handler(db, actor, rawInput) {
      const input = upsertCompanyInput.parse(rawInput)
      const { idempotencyKey, ...canonicalPayload } = input

      const { result, replayed } = await withMcpIdempotency(
        db,
        actor,
        'upsert_company',
        idempotencyKey,
        canonicalPayload,
        async () => {
          const now = new Date()
          if (!input.id) {
            const id = randomUUID()
            await db.insert(companies).values({
              id,
              userId: actor.userId,
              name: input.name.trim(),
              industry: input.industry ?? null,
              size: input.size ?? null,
              city: input.city ?? null,
              website: input.website ?? null,
              tags: input.tags ?? [],
              notesMd: input.notesMd ?? '',
              version: 1,
              createdAt: now,
              updatedAt: now,
            })
            return { id, action: 'created', version: 1, updatedAt: now.toISOString() }
          }

          if (input.expectedVersion === undefined) {
            throw new AppError(
              400,
              'EXPECTED_VERSION_REQUIRED',
              'expectedVersion is required when updating an existing company',
            )
          }

          const updated = await db
            .update(companies)
            .set({
              name: input.name.trim(),
              ...(input.industry !== undefined ? { industry: input.industry } : {}),
              ...(input.size !== undefined ? { size: input.size } : {}),
              ...(input.city !== undefined ? { city: input.city } : {}),
              ...(input.website !== undefined ? { website: input.website } : {}),
              ...(input.tags !== undefined ? { tags: input.tags } : {}),
              ...(input.notesMd !== undefined ? { notesMd: input.notesMd } : {}),
              version: input.expectedVersion + 1,
              updatedAt: now,
            })
            .where(
              and(
                eq(companies.userId, actor.userId),
                eq(companies.id, input.id),
                eq(companies.version, input.expectedVersion),
              ),
            )
            .returning({ id: companies.id, version: companies.version })

          const row = updated[0]
          if (!row) {
            throw new AppError(
              409,
              'VERSION_CONFLICT',
              'Company was not found or expectedVersion did not match current record version',
            )
          }

          return { id: row.id, action: 'updated', version: row.version, updatedAt: now.toISOString() }
        },
      )

      return { ...result, replayed }
    },
  },
  {
    name: 'list_applications',
    title: 'List Applications',
    description:
      'Lists job applications with company metadata, status filter, keyword search, and cursor pagination.',
    requiredScope: 'mcp:read',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: listApplicationsInput,
    async handler(db, actor, rawInput) {
      const input = listApplicationsInput.parse(rawInput)
      const limit = input.limit ?? 20
      const conditions = [eq(applications.userId, actor.userId)]

      if (!input.includeArchived) {
        conditions.push(eq(applications.isArchived, false))
      }
      if (input.companyId) {
        conditions.push(eq(applications.companyId, input.companyId))
      }
      if (input.status) {
        conditions.push(eq(applications.status, input.status))
      }
      if (input.cursor) {
        conditions.push(lt(applications.updatedAt, new Date(input.cursor)))
      }
      if (input.q?.trim()) {
        const pattern = `%${escapeLikePattern(input.q.trim())}%`
        const searchCond = or(
          ilike(applications.roleTitle, pattern),
          ilike(companies.name, pattern),
        )
        if (searchCond) conditions.push(searchCond)
      }

      const rows = await db
        .select({
          id: applications.id,
          companyId: applications.companyId,
          companyName: companies.name,
          roleTitle: applications.roleTitle,
          status: applications.status,
          channel: applications.channel,
          salaryRange: applications.salaryRange,
          appliedAt: applications.appliedAt,
          jdLength: applications.jdRawMd,
          version: applications.version,
          updatedAt: applications.updatedAt,
        })
        .from(applications)
        .innerJoin(
          companies,
          and(eq(applications.companyId, companies.id), eq(applications.userId, companies.userId)),
        )
        .where(and(...conditions))
        .orderBy(desc(applications.updatedAt), desc(applications.id))
        .limit(limit + 1)

      const hasMore = rows.length > limit
      const items = hasMore ? rows.slice(0, limit) : rows
      const nextCursor = hasMore ? items[items.length - 1]?.updatedAt.toISOString() ?? null : null

      return {
        items: items.map((row) => ({
          id: row.id,
          companyId: row.companyId,
          companyName: row.companyName,
          roleTitle: row.roleTitle,
          status: row.status,
          channel: row.channel,
          salaryRange: row.salaryRange,
          appliedAt: row.appliedAt ? row.appliedAt.toISOString() : null,
          jdCharCount: row.jdLength.length,
          version: row.version,
          updatedAt: row.updatedAt.toISOString(),
        })),
        nextCursor,
        hasMore,
      }
    },
  },
  {
    name: 'create_application',
    title: 'Create Application',
    description:
      'Creates a new job application linked to an existing company, records the initial status event, and supports idempotencyKey.',
    requiredScope: 'mcp:write',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: createApplicationInput,
    async handler(db, actor, rawInput) {
      const input = createApplicationInput.parse(rawInput)
      const { idempotencyKey, ...canonicalPayload } = input

      const { result, replayed } = await withMcpIdempotency(
        db,
        actor,
        'create_application',
        idempotencyKey,
        canonicalPayload,
        async () => {
          const companyRows = await db
            .select({ id: companies.id })
            .from(companies)
            .where(and(eq(companies.userId, actor.userId), eq(companies.id, input.companyId)))
            .limit(1)

          if (!companyRows[0]) {
            throw new AppError(404, 'COMPANY_NOT_FOUND', 'Referenced company was not found')
          }

          const now = new Date()
          const id = randomUUID()
          const status = input.status ?? 'saved'

          await db.transaction(async (tx) => {
            await tx.insert(applications).values({
              id,
              userId: actor.userId,
              companyId: input.companyId,
              roleTitle: input.roleTitle.trim(),
              status,
              channel: input.channel ?? null,
              salaryRange: input.salaryRange ?? null,
              appliedAt: input.appliedAt ? new Date(input.appliedAt) : null,
              jdRawMd: input.jdRawMd ?? '',
              notesMd: input.notesMd ?? '',
              version: 1,
              createdAt: now,
              updatedAt: now,
            })

            await tx.insert(applicationStatusEvents).values({
              id: randomUUID(),
              userId: actor.userId,
              applicationId: id,
              fromStatus: null,
              toStatus: status,
              note: 'Application created',
              occurredAt: now,
              createdAt: now,
            })
          })

          return { id, status, version: 1, createdAt: now.toISOString() }
        },
      )

      return { ...result, replayed }
    },
  },
] as const

export async function invokeRegisteredMcpTool(
  db: AppDb,
  actor: ActorContext,
  toolName: string,
  rawArgs: unknown,
): Promise<unknown> {
  const tool = MCP_TOOL_REGISTRY.find((entry) => entry.name === toolName)
  if (!tool) {
    throw new AppError(404, 'TOOL_NOT_FOUND', `Unknown MCP tool: ${toolName}`)
  }

  requireScope(actor, tool.requiredScope)

  const parsed = tool.inputSchema.safeParse(rawArgs ?? {})
  if (!parsed.success) {
    const summary = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ')
    throw new AppError(422, 'VALIDATION_ERROR', summary, {
      details: { issues: parsed.error.issues },
    })
  }

  return tool.handler(db, actor, parsed.data)
}
