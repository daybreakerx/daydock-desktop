import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

// ============================================================================
// 1. Identity, Auth, Sessions, MCP PATs, OAuth 2.1, Idempotency & Audit
//    (All tables in this section are strictly excluded from .daydock.zip exports)
// ============================================================================

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey(),
    email: text('email'),
    displayName: text('display_name').notNull(),
    role: text('role').notNull().default('owner'),
    passwordHash: text('password_hash'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('users_email_unique_idx')
      .on(t.email)
      .where(sql`${t.email} IS NOT NULL`),
    uniqueIndex('users_single_owner_uidx')
      .on(t.role)
      .where(sql`${t.role} = 'owner'`),
    check('users_role_check', sql`${t.role} IN ('owner', 'member')`),
  ],
)

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    userAgent: text('user_agent'),
    ip: text('ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('sessions_token_hash_uidx').on(t.tokenHash),
    index('sessions_user_expires_idx').on(t.userId, t.expiresAt),
  ],
)

export const mcpTokens = pgTable(
  'mcp_tokens',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenPrefix: text('token_prefix').notNull(),
    tokenHash: text('token_hash').notNull(),
    scopes: text('scopes').array().notNull().default(sql`ARRAY['mcp:read']::text[]`),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('mcp_tokens_prefix_uidx').on(t.tokenPrefix),
    uniqueIndex('mcp_tokens_hash_uidx').on(t.tokenHash),
    index('mcp_tokens_user_idx').on(t.userId),
  ],
)

export const oauthClients = pgTable(
  'oauth_clients',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientId: text('client_id').notNull(),
    clientSecretHash: text('client_secret_hash'),
    clientName: text('client_name').notNull(),
    redirectUris: text('redirect_uris').array().notNull(),
    grantTypes: text('grant_types')
      .array()
      .notNull()
      .default(sql`ARRAY['authorization_code', 'refresh_token']::text[]`),
    tokenEndpointAuthMethod: text('token_endpoint_auth_method').notNull().default('none'),
    registrationSource: text('registration_source').notNull().default('dcr'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('oauth_clients_client_id_uq').on(t.clientId),
    index('oauth_clients_user_idx').on(t.userId),
    check('oauth_clients_reg_source_check', sql`${t.registrationSource} IN ('dcr', 'admin')`),
    check(
      'oauth_clients_auth_method_check',
      sql`${t.tokenEndpointAuthMethod} IN ('none', 'client_secret_post', 'client_secret_basic')`,
    ),
  ],
)

export const oauthAuthorizationCodes = pgTable(
  'oauth_authorization_codes',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    resource: text('resource').notNull(),
    scopes: text('scopes').array().notNull(),
    codeChallenge: text('code_challenge').notNull(),
    codeChallengeMethod: text('code_challenge_method').notNull().default('S256'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('oauth_auth_codes_hash_uidx').on(t.codeHash),
    index('oauth_auth_codes_expires_idx').on(t.expiresAt),
    check('oauth_auth_codes_pkce_method_check', sql`${t.codeChallengeMethod} = 'S256'`),
  ],
)

export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: 'cascade' }),
    familyId: uuid('family_id').notNull(),
    accessTokenPrefix: text('access_token_prefix').notNull(),
    accessTokenHash: text('access_token_hash').notNull(),
    refreshTokenHash: text('refresh_token_hash'),
    resource: text('resource').notNull(),
    scopes: text('scopes').array().notNull(),
    accessExpiresAt: timestamp('access_expires_at', { withTimezone: true }).notNull(),
    refreshExpiresAt: timestamp('refresh_expires_at', { withTimezone: true }),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('oauth_tokens_access_prefix_uidx').on(t.accessTokenPrefix),
    uniqueIndex('oauth_tokens_access_hash_uidx').on(t.accessTokenHash),
    uniqueIndex('oauth_tokens_refresh_hash_uidx')
      .on(t.refreshTokenHash)
      .where(sql`${t.refreshTokenHash} IS NOT NULL`),
    index('oauth_tokens_family_idx').on(t.familyId),
    index('oauth_tokens_user_idx').on(t.userId),
  ],
)

export const mcpIdempotencyKeys = pgTable(
  'mcp_idempotency_keys',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    toolName: text('tool_name').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    responseJson: jsonb('response_json').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('mcp_idempotency_user_tool_key_uidx').on(t.userId, t.toolName, t.idempotencyKey),
    index('mcp_idempotency_expires_idx').on(t.expiresAt),
  ],
)

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    event: text('event').notNull(),
    actorType: text('actor_type').notNull(),
    ip: text('ip'),
    metaJson: jsonb('meta_json').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('audit_logs_user_created_idx').on(t.userId, t.createdAt)],
)

// ============================================================================
// 2. Binary File Assets (Staging -> Promote State Machine)
// ============================================================================

export const fileAssets = pgTable(
  'file_assets',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    storageKey: text('storage_key').notNull(),
    originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    sha256: text('sha256'),
    uploadStatus: text('upload_status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('file_assets_user_id_id_uq').on(t.userId, t.id),
    uniqueIndex('file_assets_storage_key_uidx').on(t.storageKey),
    index('file_assets_user_status_idx').on(t.userId, t.uploadStatus),
    check('file_assets_status_check', sql`${t.uploadStatus} IN ('pending', 'ready', 'rejected')`),
    check('file_assets_byte_size_check', sql`${t.byteSize} >= 0`),
  ],
)

// ============================================================================
// 3. Personal Profile & AI-Only Private Context Library
// ============================================================================

export const userProfiles = pgTable(
  'user_profiles',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    fullName: text('full_name'),
    phone: text('phone'),
    email: text('email'),
    githubUrl: text('github_url'),
    websiteUrl: text('website_url'),
    educationSummary: text('education_summary'),
    honorsSummary: text('honors_summary'),
    photoAssetId: uuid('photo_asset_id'),
    timezone: text('timezone').notNull().default('Asia/Shanghai'),
    extraJson: jsonb('extra_json').notNull().default(sql`'{}'::jsonb`),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'user_profiles_photo_asset_fk',
      columns: [t.userId, t.photoAssetId],
      foreignColumns: [fileAssets.userId, fileAssets.id],
    }).onDelete('restrict'),
  ],
)

export const aiContextNotes = pgTable(
  'ai_context_notes',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    category: text('category').notNull().default('other'),
    contentMd: text('content_md').notNull(),
    visibleToAgent: boolean('visible_to_agent').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    isArchived: boolean('is_archived').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('ai_context_notes_user_id_id_uq').on(t.userId, t.id),
    index('ai_context_notes_user_visible_idx').on(t.userId, t.isArchived, t.visibleToAgent),
    check(
      'ai_context_notes_category_check',
      sql`${t.category} IN ('project_detail', 'metrics', 'confidentiality', 'preference', 'other')`,
    ),
  ],
)

// ============================================================================
// 4. Resume Center (Themes, Master Resumes, Immutable Snapshots & Artifacts)
// ============================================================================

export const resumeThemes = pgTable(
  'resume_themes',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    isBuiltin: boolean('is_builtin').notNull().default(false),
    layoutVariant: text('layout_variant').notNull().default('classic-clean'),
    tokensJson: jsonb('tokens_json').notNull().default(sql`'{}'::jsonb`),
    scopedCss: text('scoped_css'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('resume_themes_user_id_id_uq').on(t.userId, t.id),
    index('resume_themes_user_idx').on(t.userId),
  ],
)

export const resumes = pgTable(
  'resumes',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    sourceType: text('source_type').notNull(),
    markdownContent: text('markdown_content'),
    intents: text('intents').array().notNull().default(sql`ARRAY[]::text[]`),
    themeId: uuid('theme_id'),
    pdfAssetId: uuid('pdf_asset_id'),
    extractedText: text('extracted_text'),
    extractionStatus: text('extraction_status'),
    textSource: text('text_source'),
    isArchived: boolean('is_archived').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('resumes_user_id_id_uq').on(t.userId, t.id),
    index('resumes_user_archived_idx').on(t.userId, t.isArchived),
    foreignKey({
      name: 'resumes_theme_fk',
      columns: [t.userId, t.themeId],
      foreignColumns: [resumeThemes.userId, resumeThemes.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'resumes_pdf_asset_fk',
      columns: [t.userId, t.pdfAssetId],
      foreignColumns: [fileAssets.userId, fileAssets.id],
    }).onDelete('restrict'),
    check(
      'resumes_source_type_payload_check',
      sql`(
        (${t.sourceType} = 'markdown' AND ${t.markdownContent} IS NOT NULL)
        OR
        (${t.sourceType} = 'uploaded_pdf' AND ${t.pdfAssetId} IS NOT NULL)
      )`,
    ),
    check(
      'resumes_extraction_status_check',
      sql`${t.extractionStatus} IS NULL OR ${t.extractionStatus} IN ('ok', 'low_text_warning', 'empty_or_scanned', 'failed')`,
    ),
    check(
      'resumes_text_source_check',
      sql`${t.textSource} IS NULL OR ${t.textSource} IN ('extracted', 'manual_override')`,
    ),
  ],
)

// ============================================================================
// 5. Companies, Applications, Status Events, Comms, Assessments, Interviews
// ============================================================================

export const companies = pgTable(
  'companies',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    industry: text('industry'),
    size: text('size'),
    city: text('city'),
    website: text('website'),
    tags: text('tags').array().notNull().default(sql`ARRAY[]::text[]`),
    notesMd: text('notes_md').notNull().default(''),
    isArchived: boolean('is_archived').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('companies_user_id_id_uq').on(t.userId, t.id),
    index('companies_user_name_idx').on(t.userId, t.name),
  ],
)

export const APPLICATION_STATUSES = [
  'saved',
  'applied',
  'screening',
  'written_test',
  'interviewing',
  'offer',
  'offer_accepted',
  'offer_declined',
  'rejected',
  'withdrawn',
] as const

export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number]

export const applications = pgTable(
  'applications',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    companyId: uuid('company_id').notNull(),
    roleTitle: text('role_title').notNull(),
    status: text('status').notNull().default('saved'),
    channel: text('channel'),
    salaryRange: text('salary_range'),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    jdRawMd: text('jd_raw_md').notNull().default(''),
    jdStructuredJson: jsonb('jd_structured_json').notNull().default(sql`'{}'::jsonb`),
    notesMd: text('notes_md').notNull().default(''),
    isArchived: boolean('is_archived').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('applications_user_id_id_uq').on(t.userId, t.id),
    index('applications_user_status_idx').on(t.userId, t.isArchived, t.status),
    index('applications_user_company_idx').on(t.userId, t.companyId),
    foreignKey({
      name: 'applications_company_fk',
      columns: [t.userId, t.companyId],
      foreignColumns: [companies.userId, companies.id],
    }).onDelete('restrict'),
    check(
      'applications_status_check',
      sql`${t.status} IN ('saved', 'applied', 'screening', 'written_test', 'interviewing', 'offer', 'offer_accepted', 'offer_declined', 'rejected', 'withdrawn')`,
    ),
  ],
)

export const applicationStatusEvents = pgTable(
  'application_status_events',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    applicationId: uuid('application_id').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    note: text('note'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('app_status_events_app_occurred_idx').on(t.userId, t.applicationId, t.occurredAt),
    foreignKey({
      name: 'app_status_events_application_fk',
      columns: [t.userId, t.applicationId],
      foreignColumns: [applications.userId, applications.id],
    }).onDelete('cascade'),
    check(
      'app_status_events_to_status_check',
      sql`${t.toStatus} IN ('saved', 'applied', 'screening', 'written_test', 'interviewing', 'offer', 'offer_accepted', 'offer_declined', 'rejected', 'withdrawn')`,
    ),
  ],
)

export const resumeSnapshots = pgTable(
  'resume_snapshots',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    applicationId: uuid('application_id').notNull(),
    sourceResumeId: uuid('source_resume_id'),
    supersedesSnapshotId: uuid('supersedes_snapshot_id'),
    sourceType: text('source_type').notNull(),
    label: text('label').notNull(),
    intentSelected: text('intent_selected'),
    markdownSnapshot: text('markdown_snapshot'),
    themeSnapshotJson: jsonb('theme_snapshot_json'),
    htmlSnapshot: text('html_snapshot'),
    extractedTextSnapshot: text('extracted_text_snapshot'),
    extractionStatus: text('extraction_status'),
    textSource: text('text_source'),
    isActive: boolean('is_active').notNull().default(true),
    correctionReason: text('correction_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('resume_snapshots_user_id_id_uq').on(t.userId, t.id),
    uniqueIndex('resume_snapshots_active_app_uidx')
      .on(t.applicationId)
      .where(sql`${t.isActive} = true`),
    index('resume_snapshots_user_app_idx').on(t.userId, t.applicationId),
    foreignKey({
      name: 'resume_snapshots_application_fk',
      columns: [t.userId, t.applicationId],
      foreignColumns: [applications.userId, applications.id],
    }).onDelete('cascade'),
    // Note: Migration SQL upgrades this to PG15+ column-level ON DELETE SET NULL (source_resume_id)
    foreignKey({
      name: 'resume_snapshots_source_resume_fk',
      columns: [t.userId, t.sourceResumeId],
      foreignColumns: [resumes.userId, resumes.id],
    }).onDelete('no action'),
    foreignKey({
      name: 'resume_snapshots_supersedes_fk',
      columns: [t.userId, t.supersedesSnapshotId],
      foreignColumns: [t.userId, t.id],
    }).onDelete('restrict'),
    check('resume_snapshots_source_type_check', sql`${t.sourceType} IN ('markdown', 'uploaded_pdf')`),
  ],
)

export const resumeSnapshotArtifacts = pgTable(
  'resume_snapshot_artifacts',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    snapshotId: uuid('snapshot_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    artifactOrigin: text('artifact_origin').notNull(),
    sha256: text('sha256').notNull(),
    rendererMetaJson: jsonb('renderer_meta_json').notNull().default(sql`'{}'::jsonb`),
    userVerified: boolean('user_verified').notNull().default(false),
    isCurrent: boolean('is_current').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('resume_snapshot_artifacts_current_uidx')
      .on(t.snapshotId)
      .where(sql`${t.isCurrent} = true`),
    index('resume_snapshot_artifacts_user_snap_idx').on(t.userId, t.snapshotId),
    foreignKey({
      name: 'resume_snapshot_artifacts_snapshot_fk',
      columns: [t.userId, t.snapshotId],
      foreignColumns: [resumeSnapshots.userId, resumeSnapshots.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'resume_snapshot_artifacts_asset_fk',
      columns: [t.userId, t.assetId],
      foreignColumns: [fileAssets.userId, fileAssets.id],
    }).onDelete('restrict'),
    check(
      'resume_snapshot_artifacts_origin_check',
      sql`${t.artifactOrigin} IN ('actual_submitted_pdf', 'master_uploaded_pdf', 'derived_render_pdf')`,
    ),
  ],
)

export const communications = pgTable(
  'communications',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    applicationId: uuid('application_id').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    channel: text('channel').notNull().default('other'),
    contactRole: text('contact_role'),
    contactName: text('contact_name'),
    summaryMd: text('summary_md').notNull(),
    isArchived: boolean('is_archived').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('communications_user_id_id_uq').on(t.userId, t.id),
    index('communications_user_app_idx').on(t.userId, t.applicationId),
    foreignKey({
      name: 'communications_application_fk',
      columns: [t.userId, t.applicationId],
      foreignColumns: [applications.userId, applications.id],
    }).onDelete('cascade'),
  ],
)

export const communicationAssets = pgTable(
  'communication_assets',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    communicationId: uuid('communication_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.communicationId, t.assetId] }),
    foreignKey({
      name: 'communication_assets_comm_fk',
      columns: [t.userId, t.communicationId],
      foreignColumns: [communications.userId, communications.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'communication_assets_asset_fk',
      columns: [t.userId, t.assetId],
      foreignColumns: [fileAssets.userId, fileAssets.id],
    }).onDelete('restrict'),
  ],
)

export const assessments = pgTable(
  'assessments',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    applicationId: uuid('application_id').notNull(),
    kind: text('kind').notNull().default('online_test'),
    platform: text('platform'),
    takenAt: timestamp('taken_at', { withTimezone: true }),
    promptMd: text('prompt_md').notNull().default(''),
    submissionMd: text('submission_md').notNull().default(''),
    repoUrl: text('repo_url'),
    reviewMd: text('review_md').notNull().default(''),
    outcome: text('outcome'),
    isArchived: boolean('is_archived').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('assessments_user_id_id_uq').on(t.userId, t.id),
    index('assessments_user_app_idx').on(t.userId, t.applicationId),
    foreignKey({
      name: 'assessments_application_fk',
      columns: [t.userId, t.applicationId],
      foreignColumns: [applications.userId, applications.id],
    }).onDelete('cascade'),
  ],
)

export const assessmentAssets = pgTable(
  'assessment_assets',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    assessmentId: uuid('assessment_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.assessmentId, t.assetId] }),
    foreignKey({
      name: 'assessment_assets_assessment_fk',
      columns: [t.userId, t.assessmentId],
      foreignColumns: [assessments.userId, assessments.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'assessment_assets_asset_fk',
      columns: [t.userId, t.assetId],
      foreignColumns: [fileAssets.userId, fileAssets.id],
    }).onDelete('restrict'),
  ],
)

export const interviews = pgTable(
  'interviews',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    applicationId: uuid('application_id').notNull(),
    roundNumber: integer('round_number').notNull(),
    roundName: text('round_name').notNull(),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    format: text('format'),
    interviewerInfo: text('interviewer_info'),
    notesMd: text('notes_md').notNull().default(''),
    qaItemsJson: jsonb('qa_items_json').notNull().default(sql`'[]'::jsonb`),
    reflectionMd: text('reflection_md').notNull().default(''),
    rating: integer('rating'),
    outcome: text('outcome'),
    isArchived: boolean('is_archived').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('interviews_user_id_id_uq').on(t.userId, t.id),
    uniqueIndex('interviews_active_round_uidx')
      .on(t.userId, t.applicationId, t.roundNumber)
      .where(sql`${t.isArchived} = false`),
    index('interviews_user_app_idx').on(t.userId, t.applicationId),
    foreignKey({
      name: 'interviews_application_fk',
      columns: [t.userId, t.applicationId],
      foreignColumns: [applications.userId, applications.id],
    }).onDelete('cascade'),
    check('interviews_round_number_check', sql`${t.roundNumber} >= 1`),
    check('interviews_rating_check', sql`${t.rating} IS NULL OR (${t.rating} >= 1 AND ${t.rating} <= 5)`),
  ],
)

export const recordings = pgTable(
  'recordings',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    interviewId: uuid('interview_id'),
    assetId: uuid('asset_id').notNull(),
    title: text('title').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }),
    durationSec: integer('duration_sec'),
    transcriptSegmentsJson: jsonb('transcript_segments_json'),
    transcriptMd: text('transcript_md').notNull().default(''),
    transcriptRevision: integer('transcript_revision').notNull().default(0),
    aiSummaryMd: text('ai_summary_md').notNull().default(''),
    sourceMetaJson: jsonb('source_meta_json').notNull().default(sql`'{}'::jsonb`),
    isArchived: boolean('is_archived').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('recordings_user_id_id_uq').on(t.userId, t.id),
    index('recordings_user_interview_idx').on(t.userId, t.interviewId),
    foreignKey({
      name: 'recordings_interview_fk',
      columns: [t.userId, t.interviewId],
      foreignColumns: [interviews.userId, interviews.id],
    }).onDelete('no action'),
    foreignKey({
      name: 'recordings_asset_fk',
      columns: [t.userId, t.assetId],
      foreignColumns: [fileAssets.userId, fileAssets.id],
    }).onDelete('restrict'),
  ],
)

// ============================================================================
// 6. Prep Materials & Global Question Bank
// ============================================================================

export const prepMaterials = pgTable(
  'prep_materials',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    applicationId: uuid('application_id'),
    companyId: uuid('company_id'),
    title: text('title').notNull(),
    kind: text('kind').notNull().default('guide'),
    contentMd: text('content_md').notNull().default(''),
    generatedByAgent: boolean('generated_by_agent').notNull().default(false),
    sourceMetaJson: jsonb('source_meta_json').notNull().default(sql`'{}'::jsonb`),
    tags: text('tags').array().notNull().default(sql`ARRAY[]::text[]`),
    isArchived: boolean('is_archived').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('prep_materials_user_id_id_uq').on(t.userId, t.id),
    index('prep_materials_user_scope_idx').on(t.userId, t.isArchived, t.scope),
    foreignKey({
      name: 'prep_materials_application_fk',
      columns: [t.userId, t.applicationId],
      foreignColumns: [applications.userId, applications.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'prep_materials_company_fk',
      columns: [t.userId, t.companyId],
      foreignColumns: [companies.userId, companies.id],
    }).onDelete('cascade'),
    check(
      'prep_materials_scope_fk_check',
      sql`(
        (${t.scope} = 'application' AND ${t.applicationId} IS NOT NULL)
        OR
        (${t.scope} = 'company' AND ${t.companyId} IS NOT NULL AND ${t.applicationId} IS NULL)
        OR
        (${t.scope} = 'general' AND ${t.applicationId} IS NULL AND ${t.companyId} IS NULL)
      )`,
    ),
  ],
)

export const questionBank = pgTable(
  'question_bank',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    questionMd: text('question_md').notNull(),
    answerMd: text('answer_md').notNull().default(''),
    followUpsMd: text('follow_ups_md').notNull().default(''),
    category: text('category').notNull().default('general'),
    tags: text('tags').array().notNull().default(sql`ARRAY[]::text[]`),
    difficulty: text('difficulty').notNull().default('medium'),
    mastery: text('mastery').notNull().default('learning'),
    isArchived: boolean('is_archived').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('question_bank_user_id_id_uq').on(t.userId, t.id),
    index('question_bank_user_cat_idx').on(t.userId, t.isArchived, t.category),
    check('question_bank_difficulty_check', sql`${t.difficulty} IN ('easy', 'medium', 'hard')`),
    check(
      'question_bank_mastery_check',
      sql`${t.mastery} IN ('unseen', 'learning', 'confident', 'mastered')`,
    ),
  ],
)

export const questionOccurrences = pgTable(
  'question_occurrences',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    questionId: uuid('question_id').notNull(),
    companyId: uuid('company_id'),
    interviewId: uuid('interview_id'),
    assessmentId: uuid('assessment_id'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('question_occurrences_dedupe_uq')
      .on(t.userId, t.questionId, t.companyId, t.interviewId, t.assessmentId)
      .nullsNotDistinct(),
    index('question_occurrences_question_idx').on(t.userId, t.questionId),
    foreignKey({
      name: 'question_occurrences_question_fk',
      columns: [t.userId, t.questionId],
      foreignColumns: [questionBank.userId, questionBank.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'question_occurrences_company_fk',
      columns: [t.userId, t.companyId],
      foreignColumns: [companies.userId, companies.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'question_occurrences_interview_fk',
      columns: [t.userId, t.interviewId],
      foreignColumns: [interviews.userId, interviews.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'question_occurrences_assessment_fk',
      columns: [t.userId, t.assessmentId],
      foreignColumns: [assessments.userId, assessments.id],
    }).onDelete('cascade'),
    check(
      'question_occurrences_source_check',
      sql`(
        (${t.interviewId} IS NOT NULL AND ${t.assessmentId} IS NULL)
        OR
        (${t.assessmentId} IS NOT NULL AND ${t.interviewId} IS NULL)
        OR
        (${t.companyId} IS NOT NULL AND ${t.interviewId} IS NULL AND ${t.assessmentId} IS NULL)
      )`,
    ),
  ],
)

// ============================================================================
// 7. Portability / Import Sessions
// ============================================================================

export const importSessions = pgTable(
  'import_sessions',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('preflight'),
    mode: text('mode').notNull().default('merge'),
    stagingStorageKey: text('staging_storage_key').notNull(),
    manifestJson: jsonb('manifest_json'),
    conflictPlanJson: jsonb('conflict_plan_json'),
    progressJson: jsonb('progress_json').notNull().default(sql`'{}'::jsonb`),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('import_sessions_user_status_idx').on(t.userId, t.status),
    check(
      'import_sessions_status_check',
      sql`${t.status} IN ('preflight', 'staging_blobs', 'verified', 'committing', 'completed', 'failed', 'cancelled')`,
    ),
    check('import_sessions_mode_check', sql`${t.mode} IN ('replace', 'merge')`),
  ],
)
