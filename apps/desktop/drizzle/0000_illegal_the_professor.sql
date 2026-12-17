CREATE TABLE "ai_context_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"content_md" text NOT NULL,
	"visible_to_agent" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_context_notes_user_id_id_uq" UNIQUE("user_id","id"),
	CONSTRAINT "ai_context_notes_category_check" CHECK ("ai_context_notes"."category" IN ('project_detail', 'metrics', 'confidentiality', 'preference', 'other'))
);
--> statement-breakpoint
CREATE TABLE "application_status_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"note" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_status_events_to_status_check" CHECK ("application_status_events"."to_status" IN ('saved', 'applied', 'screening', 'written_test', 'interviewing', 'offer', 'offer_accepted', 'offer_declined', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"role_title" text NOT NULL,
	"status" text DEFAULT 'saved' NOT NULL,
	"channel" text,
	"salary_range" text,
	"applied_at" timestamp with time zone,
	"jd_raw_md" text DEFAULT '' NOT NULL,
	"jd_structured_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notes_md" text DEFAULT '' NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "applications_user_id_id_uq" UNIQUE("user_id","id"),
	CONSTRAINT "applications_status_check" CHECK ("applications"."status" IN ('saved', 'applied', 'screening', 'written_test', 'interviewing', 'offer', 'offer_accepted', 'offer_declined', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "assessment_assets" (
	"user_id" uuid NOT NULL,
	"assessment_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assessment_assets_user_id_assessment_id_asset_id_pk" PRIMARY KEY("user_id","assessment_id","asset_id")
);
--> statement-breakpoint
CREATE TABLE "assessments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"kind" text DEFAULT 'online_test' NOT NULL,
	"platform" text,
	"taken_at" timestamp with time zone,
	"prompt_md" text DEFAULT '' NOT NULL,
	"submission_md" text DEFAULT '' NOT NULL,
	"repo_url" text,
	"review_md" text DEFAULT '' NOT NULL,
	"outcome" text,
	"is_archived" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assessments_user_id_id_uq" UNIQUE("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"event" text NOT NULL,
	"actor_type" text NOT NULL,
	"ip" text,
	"meta_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "communication_assets" (
	"user_id" uuid NOT NULL,
	"communication_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "communication_assets_user_id_communication_id_asset_id_pk" PRIMARY KEY("user_id","communication_id","asset_id")
);
--> statement-breakpoint
CREATE TABLE "communications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"channel" text DEFAULT 'other' NOT NULL,
	"contact_role" text,
	"contact_name" text,
	"summary_md" text NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "communications_user_id_id_uq" UNIQUE("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "companies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"industry" text,
	"size" text,
	"city" text,
	"website" text,
	"tags" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"notes_md" text DEFAULT '' NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "companies_user_id_id_uq" UNIQUE("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "file_assets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"category" text NOT NULL,
	"storage_key" text NOT NULL,
	"original_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"byte_size" bigint NOT NULL,
	"sha256" text,
	"upload_status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_assets_user_id_id_uq" UNIQUE("user_id","id"),
	CONSTRAINT "file_assets_status_check" CHECK ("file_assets"."upload_status" IN ('pending', 'ready', 'rejected')),
	CONSTRAINT "file_assets_byte_size_check" CHECK ("file_assets"."byte_size" >= 0)
);
--> statement-breakpoint
CREATE TABLE "import_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'preflight' NOT NULL,
	"mode" text DEFAULT 'merge' NOT NULL,
	"staging_storage_key" text NOT NULL,
	"manifest_json" jsonb,
	"conflict_plan_json" jsonb,
	"progress_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_sessions_status_check" CHECK ("import_sessions"."status" IN ('preflight', 'staging_blobs', 'verified', 'committing', 'completed', 'failed', 'cancelled')),
	CONSTRAINT "import_sessions_mode_check" CHECK ("import_sessions"."mode" IN ('replace', 'merge'))
);
--> statement-breakpoint
CREATE TABLE "interviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"round_number" integer NOT NULL,
	"round_name" text NOT NULL,
	"scheduled_at" timestamp with time zone,
	"format" text,
	"interviewer_info" text,
	"notes_md" text DEFAULT '' NOT NULL,
	"qa_items_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reflection_md" text DEFAULT '' NOT NULL,
	"rating" integer,
	"outcome" text,
	"is_archived" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interviews_user_id_id_uq" UNIQUE("user_id","id"),
	CONSTRAINT "interviews_round_number_check" CHECK ("interviews"."round_number" >= 1),
	CONSTRAINT "interviews_rating_check" CHECK ("interviews"."rating" IS NULL OR ("interviews"."rating" >= 1 AND "interviews"."rating" <= 5))
);
--> statement-breakpoint
CREATE TABLE "mcp_idempotency_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"response_json" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"scopes" text[] DEFAULT ARRAY['mcp:read']::text[] NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_authorization_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"resource" text NOT NULL,
	"scopes" text[] NOT NULL,
	"code_challenge" text NOT NULL,
	"code_challenge_method" text DEFAULT 'S256' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_auth_codes_pkce_method_check" CHECK ("oauth_authorization_codes"."code_challenge_method" = 'S256')
);
--> statement-breakpoint
CREATE TABLE "oauth_clients" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_hash" text,
	"client_name" text NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"grant_types" text[] DEFAULT ARRAY['authorization_code', 'refresh_token']::text[] NOT NULL,
	"token_endpoint_auth_method" text DEFAULT 'none' NOT NULL,
	"registration_source" text DEFAULT 'dcr' NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_clients_client_id_uq" UNIQUE("client_id"),
	CONSTRAINT "oauth_clients_reg_source_check" CHECK ("oauth_clients"."registration_source" IN ('dcr', 'admin')),
	CONSTRAINT "oauth_clients_auth_method_check" CHECK ("oauth_clients"."token_endpoint_auth_method" IN ('none', 'client_secret_post', 'client_secret_basic'))
);
--> statement-breakpoint
CREATE TABLE "oauth_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"family_id" uuid NOT NULL,
	"access_token_prefix" text NOT NULL,
	"access_token_hash" text NOT NULL,
	"refresh_token_hash" text,
	"resource" text NOT NULL,
	"scopes" text[] NOT NULL,
	"access_expires_at" timestamp with time zone NOT NULL,
	"refresh_expires_at" timestamp with time zone,
	"rotated_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prep_materials" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"application_id" uuid,
	"company_id" uuid,
	"title" text NOT NULL,
	"kind" text DEFAULT 'guide' NOT NULL,
	"content_md" text DEFAULT '' NOT NULL,
	"generated_by_agent" boolean DEFAULT false NOT NULL,
	"source_meta_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tags" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prep_materials_user_id_id_uq" UNIQUE("user_id","id"),
	CONSTRAINT "prep_materials_scope_fk_check" CHECK ((
        ("prep_materials"."scope" = 'application' AND "prep_materials"."application_id" IS NOT NULL)
        OR
        ("prep_materials"."scope" = 'company' AND "prep_materials"."company_id" IS NOT NULL AND "prep_materials"."application_id" IS NULL)
        OR
        ("prep_materials"."scope" = 'general' AND "prep_materials"."application_id" IS NULL AND "prep_materials"."company_id" IS NULL)
      ))
);
--> statement-breakpoint
CREATE TABLE "question_bank" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"question_md" text NOT NULL,
	"answer_md" text DEFAULT '' NOT NULL,
	"follow_ups_md" text DEFAULT '' NOT NULL,
	"category" text DEFAULT 'general' NOT NULL,
	"tags" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"difficulty" text DEFAULT 'medium' NOT NULL,
	"mastery" text DEFAULT 'learning' NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "question_bank_user_id_id_uq" UNIQUE("user_id","id"),
	CONSTRAINT "question_bank_difficulty_check" CHECK ("question_bank"."difficulty" IN ('easy', 'medium', 'hard')),
	CONSTRAINT "question_bank_mastery_check" CHECK ("question_bank"."mastery" IN ('unseen', 'learning', 'confident', 'mastered'))
);
--> statement-breakpoint
CREATE TABLE "question_occurrences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"company_id" uuid,
	"interview_id" uuid,
	"assessment_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "question_occurrences_dedupe_uq" UNIQUE NULLS NOT DISTINCT("user_id","question_id","company_id","interview_id","assessment_id"),
	CONSTRAINT "question_occurrences_source_check" CHECK ((
        ("question_occurrences"."interview_id" IS NOT NULL AND "question_occurrences"."assessment_id" IS NULL)
        OR
        ("question_occurrences"."assessment_id" IS NOT NULL AND "question_occurrences"."interview_id" IS NULL)
        OR
        ("question_occurrences"."company_id" IS NOT NULL AND "question_occurrences"."interview_id" IS NULL AND "question_occurrences"."assessment_id" IS NULL)
      ))
);
--> statement-breakpoint
CREATE TABLE "recordings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"interview_id" uuid,
	"asset_id" uuid NOT NULL,
	"title" text NOT NULL,
	"recorded_at" timestamp with time zone,
	"duration_sec" integer,
	"transcript_segments_json" jsonb,
	"transcript_md" text DEFAULT '' NOT NULL,
	"transcript_revision" integer DEFAULT 0 NOT NULL,
	"ai_summary_md" text DEFAULT '' NOT NULL,
	"source_meta_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recordings_user_id_id_uq" UNIQUE("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "resume_snapshot_artifacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"artifact_origin" text NOT NULL,
	"sha256" text NOT NULL,
	"renderer_meta_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"user_verified" boolean DEFAULT false NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resume_snapshot_artifacts_origin_check" CHECK ("resume_snapshot_artifacts"."artifact_origin" IN ('actual_submitted_pdf', 'master_uploaded_pdf', 'derived_render_pdf'))
);
--> statement-breakpoint
CREATE TABLE "resume_snapshots" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"source_resume_id" uuid,
	"supersedes_snapshot_id" uuid,
	"source_type" text NOT NULL,
	"label" text NOT NULL,
	"intent_selected" text,
	"markdown_snapshot" text,
	"theme_snapshot_json" jsonb,
	"html_snapshot" text,
	"extracted_text_snapshot" text,
	"extraction_status" text,
	"text_source" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"correction_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resume_snapshots_user_id_id_uq" UNIQUE("user_id","id"),
	CONSTRAINT "resume_snapshots_source_type_check" CHECK ("resume_snapshots"."source_type" IN ('markdown', 'uploaded_pdf'))
);
--> statement-breakpoint
CREATE TABLE "resume_themes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_builtin" boolean DEFAULT false NOT NULL,
	"layout_variant" text DEFAULT 'classic-clean' NOT NULL,
	"tokens_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scoped_css" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resume_themes_user_id_id_uq" UNIQUE("user_id","id")
);
--> statement-breakpoint
CREATE TABLE "resumes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"source_type" text NOT NULL,
	"markdown_content" text,
	"intents" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"theme_id" uuid,
	"pdf_asset_id" uuid,
	"extracted_text" text,
	"extraction_status" text,
	"text_source" text,
	"is_archived" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resumes_user_id_id_uq" UNIQUE("user_id","id"),
	CONSTRAINT "resumes_source_type_payload_check" CHECK ((
        ("resumes"."source_type" = 'markdown' AND "resumes"."markdown_content" IS NOT NULL)
        OR
        ("resumes"."source_type" = 'uploaded_pdf' AND "resumes"."pdf_asset_id" IS NOT NULL)
      )),
	CONSTRAINT "resumes_extraction_status_check" CHECK ("resumes"."extraction_status" IS NULL OR "resumes"."extraction_status" IN ('ok', 'low_text_warning', 'empty_or_scanned', 'failed')),
	CONSTRAINT "resumes_text_source_check" CHECK ("resumes"."text_source" IS NULL OR "resumes"."text_source" IN ('extracted', 'manual_override'))
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"user_agent" text,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"full_name" text,
	"phone" text,
	"email" text,
	"github_url" text,
	"website_url" text,
	"education_summary" text,
	"honors_summary" text,
	"photo_asset_id" uuid,
	"timezone" text DEFAULT 'Asia/Shanghai' NOT NULL,
	"extra_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text,
	"display_name" text NOT NULL,
	"role" text DEFAULT 'owner' NOT NULL,
	"password_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_role_check" CHECK ("users"."role" IN ('owner', 'member'))
);
--> statement-breakpoint
ALTER TABLE "ai_context_notes" ADD CONSTRAINT "ai_context_notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_status_events" ADD CONSTRAINT "application_status_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_status_events" ADD CONSTRAINT "app_status_events_application_fk" FOREIGN KEY ("user_id","application_id") REFERENCES "public"."applications"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_company_fk" FOREIGN KEY ("user_id","company_id") REFERENCES "public"."companies"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_assets" ADD CONSTRAINT "assessment_assets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_assets" ADD CONSTRAINT "assessment_assets_assessment_fk" FOREIGN KEY ("user_id","assessment_id") REFERENCES "public"."assessments"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_assets" ADD CONSTRAINT "assessment_assets_asset_fk" FOREIGN KEY ("user_id","asset_id") REFERENCES "public"."file_assets"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessments" ADD CONSTRAINT "assessments_application_fk" FOREIGN KEY ("user_id","application_id") REFERENCES "public"."applications"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communication_assets" ADD CONSTRAINT "communication_assets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communication_assets" ADD CONSTRAINT "communication_assets_comm_fk" FOREIGN KEY ("user_id","communication_id") REFERENCES "public"."communications"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communication_assets" ADD CONSTRAINT "communication_assets_asset_fk" FOREIGN KEY ("user_id","asset_id") REFERENCES "public"."file_assets"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communications" ADD CONSTRAINT "communications_application_fk" FOREIGN KEY ("user_id","application_id") REFERENCES "public"."applications"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_assets" ADD CONSTRAINT "file_assets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_sessions" ADD CONSTRAINT "import_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_application_fk" FOREIGN KEY ("user_id","application_id") REFERENCES "public"."applications"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_idempotency_keys" ADD CONSTRAINT "mcp_idempotency_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_tokens" ADD CONSTRAINT "mcp_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_authorization_codes" ADD CONSTRAINT "oauth_authorization_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_authorization_codes" ADD CONSTRAINT "oauth_authorization_codes_client_id_oauth_clients_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_clients"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD CONSTRAINT "oauth_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD CONSTRAINT "oauth_tokens_client_id_oauth_clients_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_clients"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_materials" ADD CONSTRAINT "prep_materials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_materials" ADD CONSTRAINT "prep_materials_application_fk" FOREIGN KEY ("user_id","application_id") REFERENCES "public"."applications"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prep_materials" ADD CONSTRAINT "prep_materials_company_fk" FOREIGN KEY ("user_id","company_id") REFERENCES "public"."companies"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_bank" ADD CONSTRAINT "question_bank_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_occurrences" ADD CONSTRAINT "question_occurrences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_occurrences" ADD CONSTRAINT "question_occurrences_question_fk" FOREIGN KEY ("user_id","question_id") REFERENCES "public"."question_bank"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_occurrences" ADD CONSTRAINT "question_occurrences_company_fk" FOREIGN KEY ("user_id","company_id") REFERENCES "public"."companies"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_occurrences" ADD CONSTRAINT "question_occurrences_interview_fk" FOREIGN KEY ("user_id","interview_id") REFERENCES "public"."interviews"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_occurrences" ADD CONSTRAINT "question_occurrences_assessment_fk" FOREIGN KEY ("user_id","assessment_id") REFERENCES "public"."assessments"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_interview_fk" FOREIGN KEY ("user_id","interview_id") REFERENCES "public"."interviews"("user_id","id") ON DELETE set null ("interview_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recordings" ADD CONSTRAINT "recordings_asset_fk" FOREIGN KEY ("user_id","asset_id") REFERENCES "public"."file_assets"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_snapshot_artifacts" ADD CONSTRAINT "resume_snapshot_artifacts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_snapshot_artifacts" ADD CONSTRAINT "resume_snapshot_artifacts_snapshot_fk" FOREIGN KEY ("user_id","snapshot_id") REFERENCES "public"."resume_snapshots"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_snapshot_artifacts" ADD CONSTRAINT "resume_snapshot_artifacts_asset_fk" FOREIGN KEY ("user_id","asset_id") REFERENCES "public"."file_assets"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_snapshots" ADD CONSTRAINT "resume_snapshots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_snapshots" ADD CONSTRAINT "resume_snapshots_application_fk" FOREIGN KEY ("user_id","application_id") REFERENCES "public"."applications"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_snapshots" ADD CONSTRAINT "resume_snapshots_source_resume_fk" FOREIGN KEY ("user_id","source_resume_id") REFERENCES "public"."resumes"("user_id","id") ON DELETE set null ("source_resume_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_snapshots" ADD CONSTRAINT "resume_snapshots_supersedes_fk" FOREIGN KEY ("user_id","supersedes_snapshot_id") REFERENCES "public"."resume_snapshots"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resume_themes" ADD CONSTRAINT "resume_themes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resumes" ADD CONSTRAINT "resumes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resumes" ADD CONSTRAINT "resumes_theme_fk" FOREIGN KEY ("user_id","theme_id") REFERENCES "public"."resume_themes"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resumes" ADD CONSTRAINT "resumes_pdf_asset_fk" FOREIGN KEY ("user_id","pdf_asset_id") REFERENCES "public"."file_assets"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_photo_asset_fk" FOREIGN KEY ("user_id","photo_asset_id") REFERENCES "public"."file_assets"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_context_notes_user_visible_idx" ON "ai_context_notes" USING btree ("user_id","is_archived","visible_to_agent");--> statement-breakpoint
CREATE INDEX "app_status_events_app_occurred_idx" ON "application_status_events" USING btree ("user_id","application_id","occurred_at");--> statement-breakpoint
CREATE INDEX "applications_user_status_idx" ON "applications" USING btree ("user_id","is_archived","status");--> statement-breakpoint
CREATE INDEX "applications_user_company_idx" ON "applications" USING btree ("user_id","company_id");--> statement-breakpoint
CREATE INDEX "assessments_user_app_idx" ON "assessments" USING btree ("user_id","application_id");--> statement-breakpoint
CREATE INDEX "audit_logs_user_created_idx" ON "audit_logs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "communications_user_app_idx" ON "communications" USING btree ("user_id","application_id");--> statement-breakpoint
CREATE INDEX "companies_user_name_idx" ON "companies" USING btree ("user_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "file_assets_storage_key_uidx" ON "file_assets" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX "file_assets_user_status_idx" ON "file_assets" USING btree ("user_id","upload_status");--> statement-breakpoint
CREATE INDEX "import_sessions_user_status_idx" ON "import_sessions" USING btree ("user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "interviews_active_round_uidx" ON "interviews" USING btree ("user_id","application_id","round_number") WHERE "interviews"."is_archived" = false;--> statement-breakpoint
CREATE INDEX "interviews_user_app_idx" ON "interviews" USING btree ("user_id","application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_idempotency_user_tool_key_uidx" ON "mcp_idempotency_keys" USING btree ("user_id","tool_name","idempotency_key");--> statement-breakpoint
CREATE INDEX "mcp_idempotency_expires_idx" ON "mcp_idempotency_keys" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_tokens_prefix_uidx" ON "mcp_tokens" USING btree ("token_prefix");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_tokens_hash_uidx" ON "mcp_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "mcp_tokens_user_idx" ON "mcp_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_auth_codes_hash_uidx" ON "oauth_authorization_codes" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "oauth_auth_codes_expires_idx" ON "oauth_authorization_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "oauth_clients_user_idx" ON "oauth_clients" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_tokens_access_prefix_uidx" ON "oauth_tokens" USING btree ("access_token_prefix");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_tokens_access_hash_uidx" ON "oauth_tokens" USING btree ("access_token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_tokens_refresh_hash_uidx" ON "oauth_tokens" USING btree ("refresh_token_hash") WHERE "oauth_tokens"."refresh_token_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "oauth_tokens_family_idx" ON "oauth_tokens" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "oauth_tokens_user_idx" ON "oauth_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "prep_materials_user_scope_idx" ON "prep_materials" USING btree ("user_id","is_archived","scope");--> statement-breakpoint
CREATE INDEX "question_bank_user_cat_idx" ON "question_bank" USING btree ("user_id","is_archived","category");--> statement-breakpoint
CREATE INDEX "question_occurrences_question_idx" ON "question_occurrences" USING btree ("user_id","question_id");--> statement-breakpoint
CREATE INDEX "recordings_user_interview_idx" ON "recordings" USING btree ("user_id","interview_id");--> statement-breakpoint
CREATE UNIQUE INDEX "resume_snapshot_artifacts_current_uidx" ON "resume_snapshot_artifacts" USING btree ("snapshot_id") WHERE "resume_snapshot_artifacts"."is_current" = true;--> statement-breakpoint
CREATE INDEX "resume_snapshot_artifacts_user_snap_idx" ON "resume_snapshot_artifacts" USING btree ("user_id","snapshot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "resume_snapshots_active_app_uidx" ON "resume_snapshots" USING btree ("application_id") WHERE "resume_snapshots"."is_active" = true;--> statement-breakpoint
CREATE INDEX "resume_snapshots_user_app_idx" ON "resume_snapshots" USING btree ("user_id","application_id");--> statement-breakpoint
CREATE INDEX "resume_themes_user_idx" ON "resume_themes" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "resumes_user_archived_idx" ON "resumes" USING btree ("user_id","is_archived");--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_token_hash_uidx" ON "sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "sessions_user_expires_idx" ON "sessions" USING btree ("user_id","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique_idx" ON "users" USING btree ("email") WHERE "users"."email" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "users_single_owner_uidx" ON "users" USING btree ("role") WHERE "users"."role" = 'owner';