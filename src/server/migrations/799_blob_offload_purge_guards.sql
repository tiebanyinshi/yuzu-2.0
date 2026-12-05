-- QM14 S7 · 清旧列守卫与封口登记（店主 2026-12-05 明确指示提前落地 S7 代码并计划缩短回退窗口；
-- docs/BLOB_OFFLOAD.md 第 3、4.12 节、docs/BLOB_OFFLOAD_S3_S7.md 第 8 节）：
--   · 本迁移只做毫秒级 DDL，不扫描、不修改、不删除任何已有附件字节（大量清列由人工运维命令
--     blob-purge-db-copies --domain <域> --operator <店主账号> [--limit N] [--batch-size N] [--validate]
--     按批执行；物理空间回收 VACUUM FULL 仅在店主批准的停机窗口按 docs/RELEASE_V800.md 执行）。
--   · 两层守卫设计说明（为什么不在 799 立即给 8 张表挂 NOT VALID CHECK）：
--       PostgreSQL 的 NOT VALID CHECK 仍会在后续每一次 UPDATE 上执行；由于 7 个安全域在合入 S7 代码时尚未完成
--       线上 blob-backfill，立即挂 CHECK (storage <> 'external' OR data IS NULL) NOT VALID 会拦住：
--         1) S6 回填按 B13 保留旧副本（db → external 且 data 原样留库供回退窗口使用）；
--         2) oa_attachments 在回填后、清列前绑定业务单据（bindAttachments 执行 UPDATE ref_type/ref_id）。
--       因此本迁移先安装「第 1 层」零阻塞触发器守卫 + 封口台账 blob_purge_seals：
--         · 8 张单列 bytea 表：严禁新 INSERT storage = 'external' 时同时写入内容列；严禁往已清空的 external 行
--           反向回写字节或篡改 external 行残留字节；放行 B13 回填（原样保留旧字节）与 bindAttachments；
--         · 6 张只追加表（erp_files / gf_files / design_asset_versions / emenu_images / studio_assets /
--           technician_photos）：在保持禁 DELETE、禁改业务列/摘要与搬回 sha256() 复核的前提下，新增放行
--           S7 清旧列（external → external，object_id 不变，OLD.<col> IS NOT NULL → NEW.<col> IS NULL），
--           并在该表已挂 <表名>_external_no_data_check 封口约束后允许搬回再回填时同步置空内容列；
--         · training_blobs / training_blob_chunks：当 blob_purge_seals 登记 'training' 后，禁止向
--           storage = 'external' 的行写入/修改分块，也禁止在仍有旧块时把行切为 external。
--       「第 2 层」表级 CHECK 约束（<表名>_external_no_data_check，先 NOT VALID 再 VALIDATE CONSTRAINT）
--       由 blob-purge-db-copies --domain <域> --validate 在该域全部 external 旧副本清零后逐域挂上并核验。
-- 风险已知：新建空表 blob_purge_seals；更新 6 张只追加表的守卫触发器为 BEFORE INSERT OR UPDATE OR DELETE
-- （仍禁删禁改业务列与摘要）；为 oa_attachments、oa_payroll_files、training_blobs、training_blob_chunks
-- 新增轻量守卫触发器；不扫表、不改不删旧数据。
-- 回滚：docs/rollback/799_blob_offload_purge_guards.down.sql（撤掉本迁移的守卫触发器、已挂的
-- _external_no_data_check 约束与 blob_purge_seals，恢复 797/798 的触发器；已人工清空的旧列不会自动恢复，
-- 需回写库内请用 blob-pull-back 或清列前完整备份）。

-- ───────────── ① 封口台账 blob_purge_seals ─────────────
CREATE TABLE IF NOT EXISTS blob_purge_seals (
  domain     text PRIMARY KEY CHECK (domain IN ('training', 'oa', 'erp', 'govflow', 'payroll', 'design', 'media')),
  sealed_at  timestamptz NOT NULL DEFAULT now(),
  sealed_by  bigint REFERENCES staff (id),
  note       text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200)
);
COMMENT ON TABLE blob_purge_seals IS 'QM14 S7：已清完库内旧副本并通过守卫核验（blob-purge-db-copies --validate）的安全域登记；未登记前允许 S6 回填按 B13 保留旧副本，登记后库外行禁止再留存库内字节';
COMMENT ON COLUMN blob_purge_seals.domain IS '已完成 S7 清旧列并封口核验的安全域（training / oa / erp / govflow / payroll / design / media）';
COMMENT ON COLUMN blob_purge_seals.sealed_at IS '最近一次通过 --validate 封口核验的时刻';
COMMENT ON COLUMN blob_purge_seals.sealed_by IS '经办店主账号（staff.id）';
COMMENT ON COLUMN blob_purge_seals.note IS '可选备注（如停机窗口说明）';

-- ───────────── ② training_blobs / training_blob_chunks 封口守卫 ─────────────
CREATE OR REPLACE FUNCTION yuzu_training_blob_chunks_external_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.blob_purge_seals WHERE domain = 'training')
     AND EXISTS (SELECT 1 FROM public.training_blobs WHERE sha256 = NEW.sha256 AND storage = 'external') THEN
    RAISE EXCEPTION 'training 已完成 S7 封口，库外行禁止写入或修改 training_blob_chunks' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS training_blob_chunks_external_guard ON training_blob_chunks;
CREATE TRIGGER training_blob_chunks_external_guard BEFORE INSERT OR UPDATE ON training_blob_chunks
  FOR EACH ROW EXECUTE FUNCTION yuzu_training_blob_chunks_external_guard();

CREATE OR REPLACE FUNCTION yuzu_training_blobs_sealed_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.storage = 'external'
     AND EXISTS (SELECT 1 FROM public.blob_purge_seals WHERE domain = 'training')
     AND EXISTS (SELECT 1 FROM public.training_blob_chunks WHERE sha256 = NEW.sha256) THEN
    RAISE EXCEPTION 'training 已完成 S7 封口，库外行禁止保留 training_blob_chunks 旧块' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS training_blobs_sealed_guard ON training_blobs;
CREATE TRIGGER training_blobs_sealed_guard BEFORE INSERT OR UPDATE ON training_blobs
  FOR EACH ROW EXECUTE FUNCTION yuzu_training_blobs_sealed_guard();

-- ───────────── ③ oa_attachments / oa_payroll_files 守卫 ─────────────
CREATE OR REPLACE FUNCTION yuzu_oa_attachments_external_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.storage = 'external' AND NEW.data IS NOT NULL THEN
      RAISE EXCEPTION 'oa_attachments 新写入库外行禁止同时保留 data 字节' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.storage = 'external' AND NEW.data IS NOT NULL
     AND NOT (OLD.data IS NOT NULL AND NEW.data IS NOT DISTINCT FROM OLD.data) THEN
    RAISE EXCEPTION 'oa_attachments 库外行禁止新写、回填或篡改 data 字节' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS oa_attachments_external_guard ON oa_attachments;
CREATE TRIGGER oa_attachments_external_guard BEFORE INSERT OR UPDATE ON oa_attachments
  FOR EACH ROW EXECUTE FUNCTION yuzu_oa_attachments_external_guard();

CREATE OR REPLACE FUNCTION yuzu_oa_payroll_files_external_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.storage = 'external' AND NEW.ciphertext IS NOT NULL THEN
      RAISE EXCEPTION 'oa_payroll_files 新写入库外行禁止同时保留 ciphertext 字节' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.storage = 'external' AND NEW.ciphertext IS NOT NULL
     AND NOT (OLD.ciphertext IS NOT NULL AND NEW.ciphertext IS NOT DISTINCT FROM OLD.ciphertext) THEN
    RAISE EXCEPTION 'oa_payroll_files 库外行禁止新写、回填或篡改 ciphertext 字节' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS oa_payroll_files_external_guard ON oa_payroll_files;
CREATE TRIGGER oa_payroll_files_external_guard BEFORE INSERT OR UPDATE ON oa_payroll_files
  FOR EACH ROW EXECUTE FUNCTION yuzu_oa_payroll_files_external_guard();

-- ───────────── ④ 6 张只追加表守卫升级（放行 S7 external 清旧列 + 拦新插 external 带字节）─────────────
CREATE OR REPLACE FUNCTION yuzu_erp_files_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.storage = 'external' AND NEW.data IS NOT NULL THEN
      RAISE EXCEPTION 'erp_files 新写入库外行禁止同时保留 data 字节' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'erp_files 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.scope, NEW.sha256, NEW.mime, NEW.size_bytes, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.scope, OLD.sha256, OLD.mime, OLD.size_bytes, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'erp_files 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  -- 回填：db → external，未封口前保留原 data 字节（B13）；已挂 S7 封口约束后允许同步置空 data
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND (
       NEW.data IS NOT DISTINCT FROM OLD.data
       OR (
         NEW.data IS NULL
         AND EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = TG_RELID AND conname = 'erp_files_external_no_data_check'
         )
       )
     ) THEN
    RETURN NEW;
  END IF;
  -- S7 清旧列：external → external，object_id 不变，仅允许把残留 data 置空
  IF OLD.storage = 'external' AND NEW.storage = 'external'
     AND OLD.object_id IS NOT NULL AND NEW.object_id = OLD.object_id
     AND OLD.data IS NOT NULL AND NEW.data IS NULL THEN
    RETURN NEW;
  END IF;
  -- 搬回：external → db，必须校验长度与 SHA-256 一致（已有旧副本时不得改写字节）
  IF OLD.storage = 'external' AND NEW.storage = 'db'
     AND NEW.object_id IS NULL
     AND NEW.data IS NOT NULL
     AND octet_length(NEW.data) = OLD.size_bytes
     AND encode(sha256(NEW.data), 'hex') = lower(OLD.sha256)
     AND (OLD.data IS NULL OR NEW.data IS NOT DISTINCT FROM OLD.data) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'erp_files 仅允许合法的存储位置搬运（db ↔ external、S7 清旧列且摘要不变）' USING ERRCODE = 'P0001';
END $$;

DROP TRIGGER IF EXISTS erp_files_append_only ON erp_files;
CREATE TRIGGER erp_files_append_only BEFORE INSERT OR UPDATE OR DELETE ON erp_files
  FOR EACH ROW EXECUTE FUNCTION yuzu_erp_files_guard();

CREATE OR REPLACE FUNCTION yuzu_gf_files_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.storage = 'external' AND NEW.content IS NOT NULL THEN
      RAISE EXCEPTION 'gf_files 新写入库外行禁止同时保留 content 字节' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'gf_files 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.owner_type, NEW.owner_id, NEW.purpose, NEW.file_name, NEW.mime, NEW.size_bytes, NEW.sha256, NEW.uploaded_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.owner_type, OLD.owner_id, OLD.purpose, OLD.file_name, OLD.mime, OLD.size_bytes, OLD.sha256, OLD.uploaded_by, OLD.created_at) THEN
    RAISE EXCEPTION 'gf_files 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND (
       NEW.content IS NOT DISTINCT FROM OLD.content
       OR (
         NEW.content IS NULL
         AND EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = TG_RELID AND conname = 'gf_files_external_no_data_check'
         )
       )
     ) THEN
    RETURN NEW;
  END IF;
  IF OLD.storage = 'external' AND NEW.storage = 'external'
     AND OLD.object_id IS NOT NULL AND NEW.object_id = OLD.object_id
     AND OLD.content IS NOT NULL AND NEW.content IS NULL THEN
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
  RAISE EXCEPTION 'gf_files 仅允许合法的存储位置搬运（db ↔ external、S7 清旧列且摘要不变）' USING ERRCODE = 'P0001';
END $$;

DROP TRIGGER IF EXISTS gf_files_append_only ON gf_files;
CREATE TRIGGER gf_files_append_only BEFORE INSERT OR UPDATE OR DELETE ON gf_files
  FOR EACH ROW EXECUTE FUNCTION yuzu_gf_files_guard();

CREATE OR REPLACE FUNCTION yuzu_design_asset_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.storage = 'external' AND NEW.data IS NOT NULL THEN
      RAISE EXCEPTION 'design_asset_versions 新写入库外行禁止同时保留 data 字节' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'design_asset_versions 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.asset_id, NEW.version_no, NEW.sha256, NEW.mime, NEW.size_bytes, NEW.width, NEW.height, NEW.font_family, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.asset_id, OLD.version_no, OLD.sha256, OLD.mime, OLD.size_bytes, OLD.width, OLD.height, OLD.font_family, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'design_asset_versions 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND (
       NEW.data IS NOT DISTINCT FROM OLD.data
       OR (
         NEW.data IS NULL
         AND EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = TG_RELID AND conname = 'design_asset_versions_external_no_data_check'
         )
       )
     ) THEN
    RETURN NEW;
  END IF;
  IF OLD.storage = 'external' AND NEW.storage = 'external'
     AND OLD.object_id IS NOT NULL AND NEW.object_id = OLD.object_id
     AND OLD.data IS NOT NULL AND NEW.data IS NULL THEN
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
  RAISE EXCEPTION 'design_asset_versions 仅允许合法的存储位置搬运（db ↔ external、S7 清旧列且摘要不变）' USING ERRCODE = 'P0001';
END $$;

DROP TRIGGER IF EXISTS design_asset_versions_guard ON design_asset_versions;
CREATE TRIGGER design_asset_versions_guard BEFORE INSERT OR UPDATE OR DELETE ON design_asset_versions
  FOR EACH ROW EXECUTE FUNCTION yuzu_design_asset_versions_guard();

CREATE OR REPLACE FUNCTION yuzu_emenu_images_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.storage = 'external' AND NEW.data IS NOT NULL THEN
      RAISE EXCEPTION 'emenu_images 新写入库外行禁止同时保留 data 字节' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'emenu_images 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.sha256, NEW.mime, NEW.size_bytes, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.sha256, OLD.mime, OLD.size_bytes, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'emenu_images 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND (
       NEW.data IS NOT DISTINCT FROM OLD.data
       OR (
         NEW.data IS NULL
         AND EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = TG_RELID AND conname = 'emenu_images_external_no_data_check'
         )
       )
     ) THEN
    RETURN NEW;
  END IF;
  IF OLD.storage = 'external' AND NEW.storage = 'external'
     AND OLD.object_id IS NOT NULL AND NEW.object_id = OLD.object_id
     AND OLD.data IS NOT NULL AND NEW.data IS NULL THEN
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
  RAISE EXCEPTION 'emenu_images 仅允许合法的存储位置搬运（db ↔ external、S7 清旧列且摘要不变）' USING ERRCODE = 'P0001';
END $$;

DROP TRIGGER IF EXISTS emenu_images_append_only ON emenu_images;
CREATE TRIGGER emenu_images_append_only BEFORE INSERT OR UPDATE OR DELETE ON emenu_images
  FOR EACH ROW EXECUTE FUNCTION yuzu_emenu_images_guard();

CREATE OR REPLACE FUNCTION yuzu_studio_assets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.storage = 'external' AND NEW.data IS NOT NULL THEN
      RAISE EXCEPTION 'studio_assets 新写入库外行禁止同时保留 data 字节' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'studio_assets 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.mime, NEW.size_bytes, NEW.width, NEW.height, NEW.name, NEW.uploaded_by, NEW.uploaded_at)
     IS DISTINCT FROM (OLD.id, OLD.mime, OLD.size_bytes, OLD.width, OLD.height, OLD.name, OLD.uploaded_by, OLD.uploaded_at) THEN
    RAISE EXCEPTION 'studio_assets 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND (
       NEW.data IS NOT DISTINCT FROM OLD.data
       OR (
         NEW.data IS NULL
         AND EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = TG_RELID AND conname = 'studio_assets_external_no_data_check'
         )
       )
     ) THEN
    RETURN NEW;
  END IF;
  IF OLD.storage = 'external' AND NEW.storage = 'external'
     AND OLD.object_id IS NOT NULL AND NEW.object_id = OLD.object_id
     AND OLD.data IS NOT NULL AND NEW.data IS NULL THEN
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
  RAISE EXCEPTION 'studio_assets 仅允许合法的存储位置搬运（db ↔ external、S7 清旧列且摘要不变）' USING ERRCODE = 'P0001';
END $$;

DROP TRIGGER IF EXISTS studio_assets_append_only ON studio_assets;
CREATE TRIGGER studio_assets_append_only BEFORE INSERT OR UPDATE OR DELETE ON studio_assets
  FOR EACH ROW EXECUTE FUNCTION yuzu_studio_assets_guard();

CREATE OR REPLACE FUNCTION yuzu_technician_photos_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.storage = 'external' AND NEW.data IS NOT NULL THEN
      RAISE EXCEPTION 'technician_photos 新写入库外行禁止同时保留 data 字节' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'technician_photos 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.sha256, NEW.mime, NEW.size_bytes, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.sha256, OLD.mime, OLD.size_bytes, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'technician_photos 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND (
       NEW.data IS NOT DISTINCT FROM OLD.data
       OR (
         NEW.data IS NULL
         AND EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = TG_RELID AND conname = 'technician_photos_external_no_data_check'
         )
       )
     ) THEN
    RETURN NEW;
  END IF;
  IF OLD.storage = 'external' AND NEW.storage = 'external'
     AND OLD.object_id IS NOT NULL AND NEW.object_id = OLD.object_id
     AND OLD.data IS NOT NULL AND NEW.data IS NULL THEN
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
  RAISE EXCEPTION 'technician_photos 仅允许合法的存储位置搬运（db ↔ external、S7 清旧列且摘要不变）' USING ERRCODE = 'P0001';
END $$;

DROP TRIGGER IF EXISTS technician_photos_append_only ON technician_photos;
CREATE TRIGGER technician_photos_append_only BEFORE INSERT OR UPDATE OR DELETE ON technician_photos
  FOR EACH ROW EXECUTE FUNCTION yuzu_technician_photos_guard();
