-- QM14 S6 第 1 批 · 其余模块附件存到库外（店主 2026-12-05 指示开做 S6；docs/BLOB_OFFLOAD.md 第 3、4.10 节、docs/BLOB_OFFLOAD_S3_S7.md 第 7 节）：
--   · oa_attachments（安全域 oa）：原图 data 迁库外，缩略图 thumb（≤ 200 KB）照旧留库；
--   · erp_files（安全域 erp）：供应商合同、收货单、进项/销项发票、供应商证照、合同扫描件 PDF 迁库外（不给短链，B10）；
--   · gf_files（安全域 govflow）：GovFlow 微信特批 OK 截图与补登证据原件迁库外（不给短链，B10）。
-- 每张表照 794 的写法加 storage（db / external，常量默认 db，不重写表）与 object_id（外键到 blob_objects，建部分索引），
-- 内容列去掉 NOT NULL，换成 storage_check 约束（db 必有内容且 object_id 为空；external 必有 object_id，回填阶段旧列保留至 S7，B13）；
-- 约束与外键均先 NOT VALID 再 VALIDATE。
-- erp_files 与 gf_files 原有 append_only 触发器（yuzu_forbid_mutation）替换为存储迁移守卫触发器：
--   · 仍严禁 DELETE，仍严禁改动任何业务列（id、scope/owner/purpose/file_name、mime、size_bytes、sha256、上传人、创建时间）；
--   · 仅放行两条合法的存储位置变更：
--       1) db → external（回填）：object_id 非空且原内容列字节不变（B13 双读保留旧列）；
--       2) external → db（搬回）：object_id 置空、内容列非空、字节长度等于 size_bytes 且 PG 内置 sha256() 等于登记的 sha256（已有旧列时字节不变）。
-- 风险已知：三张表加两列（storage 为常量默认值不重写表，object_id 无默认值）、去掉内容列 NOT NULL、替换只追加触发器（仍禁删禁改业务列与内容摘要）；不改不删旧数据。
-- 回滚：docs/rollback/797_blob_offload_batch1.down.sql（三张表任一存在 storage = 'external' 或内容列为空时拒绝执行）。

-- ───────────── ① oa_attachments（安全域 oa）─────────────
ALTER TABLE oa_attachments ADD COLUMN IF NOT EXISTS storage text NOT NULL DEFAULT 'db';
ALTER TABLE oa_attachments ADD COLUMN IF NOT EXISTS object_id bigint;
ALTER TABLE oa_attachments ALTER COLUMN data DROP NOT NULL;

ALTER TABLE oa_attachments ADD CONSTRAINT oa_attachments_storage_check
  CHECK (
    storage IN ('db', 'external')
    AND (
      (storage = 'db' AND data IS NOT NULL AND object_id IS NULL)
      OR (storage = 'external' AND object_id IS NOT NULL)
    )
  ) NOT VALID;
ALTER TABLE oa_attachments ADD CONSTRAINT oa_attachments_object_id_fkey
  FOREIGN KEY (object_id) REFERENCES blob_objects (id) NOT VALID;

ALTER TABLE oa_attachments VALIDATE CONSTRAINT oa_attachments_storage_check;
ALTER TABLE oa_attachments VALIDATE CONSTRAINT oa_attachments_object_id_fkey;

CREATE INDEX IF NOT EXISTS oa_attachments_object_id_fk_idx
  ON oa_attachments (object_id) WHERE object_id IS NOT NULL;

COMMENT ON COLUMN oa_attachments.data IS 'QM14 S6：附件原文件字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本）；缩略图 thumb（≤ 200 KB）照旧留库';
COMMENT ON COLUMN oa_attachments.storage IS 'QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 oa），开关关着也按此列兼容读';
COMMENT ON COLUMN oa_attachments.object_id IS 'QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空）';

-- ───────────── ② erp_files（安全域 erp）─────────────
ALTER TABLE erp_files ADD COLUMN IF NOT EXISTS storage text NOT NULL DEFAULT 'db';
ALTER TABLE erp_files ADD COLUMN IF NOT EXISTS object_id bigint;
ALTER TABLE erp_files ALTER COLUMN data DROP NOT NULL;

ALTER TABLE erp_files ADD CONSTRAINT erp_files_storage_check
  CHECK (
    storage IN ('db', 'external')
    AND (
      (storage = 'db' AND data IS NOT NULL AND object_id IS NULL)
      OR (storage = 'external' AND object_id IS NOT NULL)
    )
  ) NOT VALID;
ALTER TABLE erp_files ADD CONSTRAINT erp_files_object_id_fkey
  FOREIGN KEY (object_id) REFERENCES blob_objects (id) NOT VALID;

ALTER TABLE erp_files VALIDATE CONSTRAINT erp_files_storage_check;
ALTER TABLE erp_files VALIDATE CONSTRAINT erp_files_object_id_fkey;

CREATE INDEX IF NOT EXISTS erp_files_object_id_fk_idx
  ON erp_files (object_id) WHERE object_id IS NOT NULL;

CREATE OR REPLACE FUNCTION yuzu_erp_files_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'erp_files 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.scope, NEW.sha256, NEW.mime, NEW.size_bytes, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.scope, OLD.sha256, OLD.mime, OLD.size_bytes, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'erp_files 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  -- 回填：db → external，保留原 data 字节（B13，S7 前不删旧列）
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND NEW.data IS NOT DISTINCT FROM OLD.data THEN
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
  RAISE EXCEPTION 'erp_files 仅允许合法的存储位置搬运（db ↔ external 且摘要不变）' USING ERRCODE = 'P0001';
END $$;

DROP TRIGGER IF EXISTS erp_files_append_only ON erp_files;
CREATE TRIGGER erp_files_append_only BEFORE UPDATE OR DELETE ON erp_files
  FOR EACH ROW EXECUTE FUNCTION yuzu_erp_files_guard();

COMMENT ON COLUMN erp_files.data IS 'QM14 S6：PDF 文件字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本）';
COMMENT ON COLUMN erp_files.storage IS 'QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 erp），开关关着也按此列兼容读';
COMMENT ON COLUMN erp_files.object_id IS 'QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空）';

-- ───────────── ③ gf_files（安全域 govflow）─────────────
ALTER TABLE gf_files ADD COLUMN IF NOT EXISTS storage text NOT NULL DEFAULT 'db';
ALTER TABLE gf_files ADD COLUMN IF NOT EXISTS object_id bigint;
ALTER TABLE gf_files ALTER COLUMN content DROP NOT NULL;

ALTER TABLE gf_files ADD CONSTRAINT gf_files_storage_check
  CHECK (
    storage IN ('db', 'external')
    AND (
      (storage = 'db' AND content IS NOT NULL AND object_id IS NULL)
      OR (storage = 'external' AND object_id IS NOT NULL)
    )
  ) NOT VALID;
ALTER TABLE gf_files ADD CONSTRAINT gf_files_object_id_fkey
  FOREIGN KEY (object_id) REFERENCES blob_objects (id) NOT VALID;

ALTER TABLE gf_files VALIDATE CONSTRAINT gf_files_storage_check;
ALTER TABLE gf_files VALIDATE CONSTRAINT gf_files_object_id_fkey;

CREATE INDEX IF NOT EXISTS gf_files_object_id_fk_idx
  ON gf_files (object_id) WHERE object_id IS NOT NULL;

CREATE OR REPLACE FUNCTION yuzu_gf_files_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'gf_files 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.owner_type, NEW.owner_id, NEW.purpose, NEW.file_name, NEW.mime, NEW.size_bytes, NEW.sha256, NEW.uploaded_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.owner_type, OLD.owner_id, OLD.purpose, OLD.file_name, OLD.mime, OLD.size_bytes, OLD.sha256, OLD.uploaded_by, OLD.created_at) THEN
    RAISE EXCEPTION 'gf_files 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
  END IF;
  -- 回填：db → external，保留原 content 字节（B13，S7 前不删旧列）
  IF OLD.storage = 'db' AND NEW.storage = 'external'
     AND NEW.object_id IS NOT NULL
     AND NEW.content IS NOT DISTINCT FROM OLD.content THEN
    RETURN NEW;
  END IF;
  -- 搬回：external → db，必须校验长度与 SHA-256 一致（已有旧副本时不得改写字节）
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

COMMENT ON COLUMN gf_files.content IS 'QM14 S6：证据原件字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本）';
COMMENT ON COLUMN gf_files.storage IS 'QM14 S6：内容放在哪——db 在本表 content 列；external 在库外（object_id 指向 blob_objects，安全域 govflow），开关关着也按此列兼容读';
COMMENT ON COLUMN gf_files.object_id IS 'QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空）';
