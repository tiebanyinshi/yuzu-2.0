-- QM14 S6 第 2 批 · 其余模块附件存到库外（docs/BLOB_OFFLOAD.md 第 3、4.11 节、docs/BLOB_OFFLOAD_S3_S7.md 第 7 节）：
--   · oa_payroll_files（安全域 payroll）：仅把 AES-256-GCM 密文 ciphertext 迁库外（key = payroll/<密文sha256前两位>/<密文sha256>）；
--     iv、tag、key_id 照旧留库，密钥照旧不出服务器，解密只在服务端，不给短链（B10）；
--   · design_asset_versions（安全域 design）：Design 素材库字体/图片/视频各版原文件迁库外（保留 Range 206 流式读）；
--   · emenu_images（安全域 media）：平板电子菜单与菜品管理图片迁库外；
--   · studio_assets（安全域 media）：UI 工作台素材（主键 id 即 64 位 SHA-256）迁库外（含小程序只读发布素材兼容读）；
--   · technician_photos（安全域 media）：技师榜单照片迁库外。
-- 每张表照 794 / 797 的写法加 storage（db / external，常量默认 db，不重写表）与 object_id（外键到 blob_objects，建部分索引），
-- 内容列去掉 NOT NULL，换成 storage_check 约束（db 必有内容且 object_id 为空；external 必有 object_id，回填阶段旧列保留至 S7，B13）；
-- 约束与外键均先 NOT VALID 再 VALIDATE。
-- 原有只追加触发器（design_asset_versions_guard、emenu_images_append_only、studio_assets_append_only、technician_photos_append_only）
-- 替换为存储搬运守卫触发器：仍严禁 DELETE 与改动任何业务列/内容摘要，仅放行保留旧副本的 db → external 与经 PG 内置 sha256() 复核一致的 external → db；
-- yuzu_design_append_only() 仍被 design_slot_assignments / design_assign_fences 使用，原样保留不改。
-- 风险已知：五张表加两列（storage 常量默认不重写表）、去掉内容列 NOT NULL、替换四张表的只追加触发器；不改不删旧数据。
-- 回滚：docs/rollback/798_blob_offload_batch2.down.sql（五张表任一存在 storage = 'external' 或内容列为空时拒绝执行）。

-- ───────────── ① oa_payroll_files（安全域 payroll，只放密文）─────────────
ALTER TABLE oa_payroll_files ADD COLUMN IF NOT EXISTS storage text NOT NULL DEFAULT 'db';
ALTER TABLE oa_payroll_files ADD COLUMN IF NOT EXISTS object_id bigint;
ALTER TABLE oa_payroll_files ALTER COLUMN ciphertext DROP NOT NULL;

ALTER TABLE oa_payroll_files ADD CONSTRAINT oa_payroll_files_storage_check
  CHECK (
    storage IN ('db', 'external')
    AND (
      (storage = 'db' AND ciphertext IS NOT NULL AND object_id IS NULL)
      OR (storage = 'external' AND object_id IS NOT NULL)
    )
  ) NOT VALID;
ALTER TABLE oa_payroll_files ADD CONSTRAINT oa_payroll_files_object_id_fkey
  FOREIGN KEY (object_id) REFERENCES blob_objects (id) NOT VALID;

ALTER TABLE oa_payroll_files VALIDATE CONSTRAINT oa_payroll_files_storage_check;
ALTER TABLE oa_payroll_files VALIDATE CONSTRAINT oa_payroll_files_object_id_fkey;

CREATE INDEX IF NOT EXISTS oa_payroll_files_object_id_fk_idx
  ON oa_payroll_files (object_id) WHERE object_id IS NOT NULL;

COMMENT ON COLUMN oa_payroll_files.ciphertext IS 'QM14 S6：工资表原件 AES-256-GCM 密文字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本）；iv、tag、key_id 与密钥照旧不出库/服务器';
COMMENT ON COLUMN oa_payroll_files.storage IS 'QM14 S6：密文放在哪——db 在本表 ciphertext 列；external 在库外（object_id 指向 blob_objects，安全域 payroll，按密文 SHA-256 寻址），开关关着也按此列兼容读';
COMMENT ON COLUMN oa_payroll_files.object_id IS 'QM14 S6：库外密文对象登记编号（storage = external 时必填，storage = db 时为空）';

-- ───────────── ② design_asset_versions（安全域 design）─────────────
ALTER TABLE design_asset_versions ADD COLUMN IF NOT EXISTS storage text NOT NULL DEFAULT 'db';
ALTER TABLE design_asset_versions ADD COLUMN IF NOT EXISTS object_id bigint;
ALTER TABLE design_asset_versions ALTER COLUMN data DROP NOT NULL;

ALTER TABLE design_asset_versions ADD CONSTRAINT design_asset_versions_storage_check
  CHECK (
    storage IN ('db', 'external')
    AND (
      (storage = 'db' AND data IS NOT NULL AND object_id IS NULL)
      OR (storage = 'external' AND object_id IS NOT NULL)
    )
  ) NOT VALID;
ALTER TABLE design_asset_versions ADD CONSTRAINT design_asset_versions_object_id_fkey
  FOREIGN KEY (object_id) REFERENCES blob_objects (id) NOT VALID;

ALTER TABLE design_asset_versions VALIDATE CONSTRAINT design_asset_versions_storage_check;
ALTER TABLE design_asset_versions VALIDATE CONSTRAINT design_asset_versions_object_id_fkey;

CREATE INDEX IF NOT EXISTS design_asset_versions_object_id_fk_idx
  ON design_asset_versions (object_id) WHERE object_id IS NOT NULL;

CREATE OR REPLACE FUNCTION yuzu_design_asset_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'design_asset_versions 只追加，禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.asset_id, NEW.version_no, NEW.sha256, NEW.mime, NEW.size_bytes, NEW.width, NEW.height, NEW.font_family, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.asset_id, OLD.version_no, OLD.sha256, OLD.mime, OLD.size_bytes, OLD.width, OLD.height, OLD.font_family, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'design_asset_versions 禁止修改业务字段与内容摘要' USING ERRCODE = 'P0001';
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
  RAISE EXCEPTION 'design_asset_versions 仅允许合法的存储位置搬运（db ↔ external 且摘要不变）' USING ERRCODE = 'P0001';
END $$;

DROP TRIGGER IF EXISTS design_asset_versions_guard ON design_asset_versions;
CREATE TRIGGER design_asset_versions_guard BEFORE UPDATE OR DELETE ON design_asset_versions
  FOR EACH ROW EXECUTE FUNCTION yuzu_design_asset_versions_guard();

COMMENT ON COLUMN design_asset_versions.data IS 'QM14 S6：素材原文件字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本）';
COMMENT ON COLUMN design_asset_versions.storage IS 'QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 design），开关关着也按此列兼容读';
COMMENT ON COLUMN design_asset_versions.object_id IS 'QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空）';

-- ───────────── ③ emenu_images（安全域 media）─────────────
ALTER TABLE emenu_images ADD COLUMN IF NOT EXISTS storage text NOT NULL DEFAULT 'db';
ALTER TABLE emenu_images ADD COLUMN IF NOT EXISTS object_id bigint;
ALTER TABLE emenu_images ALTER COLUMN data DROP NOT NULL;

ALTER TABLE emenu_images ADD CONSTRAINT emenu_images_storage_check
  CHECK (
    storage IN ('db', 'external')
    AND (
      (storage = 'db' AND data IS NOT NULL AND object_id IS NULL)
      OR (storage = 'external' AND object_id IS NOT NULL)
    )
  ) NOT VALID;
ALTER TABLE emenu_images ADD CONSTRAINT emenu_images_object_id_fkey
  FOREIGN KEY (object_id) REFERENCES blob_objects (id) NOT VALID;

ALTER TABLE emenu_images VALIDATE CONSTRAINT emenu_images_storage_check;
ALTER TABLE emenu_images VALIDATE CONSTRAINT emenu_images_object_id_fkey;

CREATE INDEX IF NOT EXISTS emenu_images_object_id_fk_idx
  ON emenu_images (object_id) WHERE object_id IS NOT NULL;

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

COMMENT ON COLUMN emenu_images.data IS 'QM14 S6：电子菜单/菜品图片字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本）';
COMMENT ON COLUMN emenu_images.storage IS 'QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 media），开关关着也按此列兼容读';
COMMENT ON COLUMN emenu_images.object_id IS 'QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空）';

-- ───────────── ④ studio_assets（安全域 media，主键 id 即 sha256）─────────────
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS storage text NOT NULL DEFAULT 'db';
ALTER TABLE studio_assets ADD COLUMN IF NOT EXISTS object_id bigint;
ALTER TABLE studio_assets ALTER COLUMN data DROP NOT NULL;

ALTER TABLE studio_assets ADD CONSTRAINT studio_assets_storage_check
  CHECK (
    storage IN ('db', 'external')
    AND (
      (storage = 'db' AND data IS NOT NULL AND object_id IS NULL)
      OR (storage = 'external' AND object_id IS NOT NULL)
    )
  ) NOT VALID;
ALTER TABLE studio_assets ADD CONSTRAINT studio_assets_object_id_fkey
  FOREIGN KEY (object_id) REFERENCES blob_objects (id) NOT VALID;

ALTER TABLE studio_assets VALIDATE CONSTRAINT studio_assets_storage_check;
ALTER TABLE studio_assets VALIDATE CONSTRAINT studio_assets_object_id_fkey;

CREATE INDEX IF NOT EXISTS studio_assets_object_id_fk_idx
  ON studio_assets (object_id) WHERE object_id IS NOT NULL;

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

COMMENT ON COLUMN studio_assets.data IS 'QM14 S6：工作台素材字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本）';
COMMENT ON COLUMN studio_assets.storage IS 'QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 media），开关关着也按此列兼容读';
COMMENT ON COLUMN studio_assets.object_id IS 'QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空）';

-- ───────────── ⑤ technician_photos（安全域 media）─────────────
ALTER TABLE technician_photos ADD COLUMN IF NOT EXISTS storage text NOT NULL DEFAULT 'db';
ALTER TABLE technician_photos ADD COLUMN IF NOT EXISTS object_id bigint;
ALTER TABLE technician_photos ALTER COLUMN data DROP NOT NULL;

ALTER TABLE technician_photos ADD CONSTRAINT technician_photos_storage_check
  CHECK (
    storage IN ('db', 'external')
    AND (
      (storage = 'db' AND data IS NOT NULL AND object_id IS NULL)
      OR (storage = 'external' AND object_id IS NOT NULL)
    )
  ) NOT VALID;
ALTER TABLE technician_photos ADD CONSTRAINT technician_photos_object_id_fkey
  FOREIGN KEY (object_id) REFERENCES blob_objects (id) NOT VALID;

ALTER TABLE technician_photos VALIDATE CONSTRAINT technician_photos_storage_check;
ALTER TABLE technician_photos VALIDATE CONSTRAINT technician_photos_object_id_fkey;

CREATE INDEX IF NOT EXISTS technician_photos_object_id_fk_idx
  ON technician_photos (object_id) WHERE object_id IS NOT NULL;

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

COMMENT ON COLUMN technician_photos.data IS 'QM14 S6：技师照片字节（storage = db 时必填；新写 storage = external 时为空，回填行在 S7 前保留旧副本）';
COMMENT ON COLUMN technician_photos.storage IS 'QM14 S6：内容放在哪——db 在本表 data 列；external 在库外（object_id 指向 blob_objects，安全域 media），开关关着也按此列兼容读';
COMMENT ON COLUMN technician_photos.object_id IS 'QM14 S6：库外对象登记编号（storage = external 时必填，storage = db 时为空）';
