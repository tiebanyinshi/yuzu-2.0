-- 回滚 799_blob_offload_purge_guards.sql（QM14 S7：清旧列守卫触发器、已挂封口约束与 blob_purge_seals 台账）。
-- 先停服务、先备份；回滚 798 / 797 / 794 之前须先执行本脚本。
-- 说明：S6（v8.3.81）原本就兼容读取 data/content/ciphertext 为 NULL 的 storage = 'external' 行；
-- 已通过 blob-purge-db-copies 人工清空的库内旧副本不会随本脚本自动恢复——如需写回库内，
-- 请执行 blob-pull-back --domain <域> --operator <店主账号>，或从清列前的完整备份恢复。
BEGIN;

-- 移除已通过 blob-purge-db-copies --validate 挂上的第 2 层表级 CHECK 约束（如有）
ALTER TABLE technician_photos DROP CONSTRAINT IF EXISTS technician_photos_external_no_data_check;
ALTER TABLE studio_assets DROP CONSTRAINT IF EXISTS studio_assets_external_no_data_check;
ALTER TABLE emenu_images DROP CONSTRAINT IF EXISTS emenu_images_external_no_data_check;
ALTER TABLE design_asset_versions DROP CONSTRAINT IF EXISTS design_asset_versions_external_no_data_check;
ALTER TABLE oa_payroll_files DROP CONSTRAINT IF EXISTS oa_payroll_files_external_no_data_check;
ALTER TABLE gf_files DROP CONSTRAINT IF EXISTS gf_files_external_no_data_check;
ALTER TABLE erp_files DROP CONSTRAINT IF EXISTS erp_files_external_no_data_check;
ALTER TABLE oa_attachments DROP CONSTRAINT IF EXISTS oa_attachments_external_no_data_check;

-- 恢复 6 张只追加表的 797 / 798 守卫函数与 BEFORE UPDATE OR DELETE 触发器
CREATE OR REPLACE FUNCTION yuzu_technician_photos_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'technician_photos 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.sha256, NEW.mime, NEW.size_bytes, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.sha256, OLD.mime, OLD.size_bytes, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'technician_photos 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND NEW.data IS NOT DISTINCT FROM OLD.data THEN
    RETURN NEW;
  END IF;
  IF OLD.storage = 'external' AND NEW.storage = 'db'
     AND NEW.object_id IS NULL
     AND NEW.data IS NOT NULL
     AND octet_length(NEW.data) = OLD.size_bytes
     AND encode(sha256(NEW.data), 'hex') = lower(OLD.sha256)
     AND (OLD.data IS NULL OR NEW.data IS NOT DISTINCT FROM OLD.data) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'technician_photos 仅允许合法的存储位置搬运（db ↔ external 且摘要不变）' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS technician_photos_append_only ON technician_photos;
CREATE TRIGGER technician_photos_append_only BEFORE UPDATE OR DELETE ON technician_photos
  FOR EACH ROW EXECUTE FUNCTION yuzu_technician_photos_guard();

CREATE OR REPLACE FUNCTION yuzu_studio_assets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'studio_assets 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.mime, NEW.size_bytes, NEW.width, NEW.height, NEW.name, NEW.uploaded_by, NEW.uploaded_at)
     IS DISTINCT FROM (OLD.id, OLD.mime, OLD.size_bytes, OLD.width, OLD.height, OLD.name, OLD.uploaded_by, OLD.uploaded_at) THEN
    RAISE EXCEPTION 'studio_assets 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND NEW.data IS NOT DISTINCT FROM OLD.data THEN
    RETURN NEW;
  END IF;
  IF OLD.storage = 'external' AND NEW.storage = 'db'
     AND NEW.object_id IS NULL
     AND NEW.data IS NOT NULL
     AND octet_length(NEW.data) = OLD.size_bytes
     AND encode(sha256(NEW.data), 'hex') = lower(OLD.id)
     AND (OLD.data IS NULL OR NEW.data IS NOT DISTINCT FROM OLD.data) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'studio_assets 仅允许合法的存储位置搬运（db ↔ external 且摘要不变）' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS studio_assets_append_only ON studio_assets;
CREATE TRIGGER studio_assets_append_only BEFORE UPDATE OR DELETE ON studio_assets
  FOR EACH ROW EXECUTE FUNCTION yuzu_studio_assets_guard();

CREATE OR REPLACE FUNCTION yuzu_emenu_images_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'emenu_images 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.sha256, NEW.mime, NEW.size_bytes, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.sha256, OLD.mime, OLD.size_bytes, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'emenu_images 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND NEW.data IS NOT DISTINCT FROM OLD.data THEN
    RETURN NEW;
  END IF;
  IF OLD.storage = 'external' AND NEW.storage = 'db'
     AND NEW.object_id IS NULL
     AND NEW.data IS NOT NULL
     AND octet_length(NEW.data) = OLD.size_bytes
     AND encode(sha256(NEW.data), 'hex') = lower(OLD.sha256)
     AND (OLD.data IS NULL OR NEW.data IS NOT DISTINCT FROM OLD.data) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'emenu_images 仅允许合法的存储位置搬运（db ↔ external 且摘要不变）' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS emenu_images_append_only ON emenu_images;
CREATE TRIGGER emenu_images_append_only BEFORE UPDATE OR DELETE ON emenu_images
  FOR EACH ROW EXECUTE FUNCTION yuzu_emenu_images_guard();

CREATE OR REPLACE FUNCTION yuzu_design_asset_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'design_asset_versions 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.asset_id, NEW.version_no, NEW.sha256, NEW.mime, NEW.size_bytes, NEW.width, NEW.height, NEW.font_family, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.asset_id, OLD.version_no, OLD.sha256, OLD.mime, OLD.size_bytes, OLD.width, OLD.height, OLD.font_family, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'design_asset_versions 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND NEW.data IS NOT DISTINCT FROM OLD.data THEN
    RETURN NEW;
  END IF;
  IF OLD.storage = 'external' AND NEW.storage = 'db'
     AND NEW.object_id IS NULL
     AND NEW.data IS NOT NULL
     AND octet_length(NEW.data) = OLD.size_bytes
     AND encode(sha256(NEW.data), 'hex') = lower(OLD.sha256)
     AND (OLD.data IS NULL OR NEW.data IS NOT DISTINCT FROM OLD.data) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'design_asset_versions 仅允许合法的存储位置搬运（db ↔ external 且摘要不变）' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS design_asset_versions_guard ON design_asset_versions;
CREATE TRIGGER design_asset_versions_guard BEFORE UPDATE OR DELETE ON design_asset_versions
  FOR EACH ROW EXECUTE FUNCTION yuzu_design_asset_versions_guard();

CREATE OR REPLACE FUNCTION yuzu_gf_files_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'gf_files 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.owner_type, NEW.owner_id, NEW.purpose, NEW.file_name, NEW.mime, NEW.size_bytes, NEW.sha256, NEW.uploaded_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.owner_type, OLD.owner_id, OLD.purpose, OLD.file_name, OLD.mime, OLD.size_bytes, OLD.sha256, OLD.uploaded_by, OLD.created_at) THEN
    RAISE EXCEPTION 'gf_files 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND NEW.content IS NOT DISTINCT FROM OLD.content THEN
    RETURN NEW;
  END IF;
  IF OLD.storage = 'external' AND NEW.storage = 'db'
     AND NEW.object_id IS NULL
     AND NEW.content IS NOT NULL
     AND octet_length(NEW.content) = OLD.size_bytes
     AND encode(sha256(NEW.content), 'hex') = lower(OLD.sha256)
     AND (OLD.content IS NULL OR NEW.content IS NOT DISTINCT FROM OLD.content) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'gf_files 仅允许合法的存储位置搬运（db ↔ external 且摘要不变）' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS gf_files_append_only ON gf_files;
CREATE TRIGGER gf_files_append_only BEFORE UPDATE OR DELETE ON gf_files
  FOR EACH ROW EXECUTE FUNCTION yuzu_gf_files_guard();

CREATE OR REPLACE FUNCTION yuzu_erp_files_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'erp_files 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.scope, NEW.sha256, NEW.mime, NEW.size_bytes, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.scope, OLD.sha256, OLD.mime, OLD.size_bytes, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'erp_files 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND NEW.data IS NOT DISTINCT FROM OLD.data THEN
    RETURN NEW;
  END IF;
  IF OLD.storage = 'external' AND NEW.storage = 'db'
     AND NEW.object_id IS NULL
     AND NEW.data IS NOT NULL
     AND octet_length(NEW.data) = OLD.size_bytes
     AND encode(sha256(NEW.data), 'hex') = lower(OLD.sha256)
     AND (OLD.data IS NULL OR NEW.data IS NOT DISTINCT FROM OLD.data) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'erp_files 仅允许合法的存储位置搬运（db ↔ external 且摘要不变）' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS erp_files_append_only ON erp_files;
CREATE TRIGGER erp_files_append_only BEFORE UPDATE OR DELETE ON erp_files
  FOR EACH ROW EXECUTE FUNCTION yuzu_erp_files_guard();

-- 移除 oa_payroll_files / oa_attachments / training_blobs / training_blob_chunks 新增守卫
DROP TRIGGER IF EXISTS oa_payroll_files_external_guard ON oa_payroll_files;
DROP FUNCTION IF EXISTS yuzu_oa_payroll_files_external_guard();

DROP TRIGGER IF EXISTS oa_attachments_external_guard ON oa_attachments;
DROP FUNCTION IF EXISTS yuzu_oa_attachments_external_guard();

DROP TRIGGER IF EXISTS training_blobs_sealed_guard ON training_blobs;
DROP FUNCTION IF EXISTS yuzu_training_blobs_sealed_guard();

DROP TRIGGER IF EXISTS training_blob_chunks_external_guard ON training_blob_chunks;
DROP FUNCTION IF EXISTS yuzu_training_blob_chunks_external_guard();

DROP TABLE IF EXISTS blob_purge_seals;

DELETE FROM schema_migrations WHERE version = '799_blob_offload_purge_guards.sql';
COMMIT;
