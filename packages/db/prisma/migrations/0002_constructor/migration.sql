ALTER TABLE "projects" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'classic';

ALTER TABLE "project_renders" ADD COLUMN "meta_json" JSONB;
