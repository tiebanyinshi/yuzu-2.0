-- QM14 S1 附件存到库外的兼容层（店主 2026-12-04 确认 QM14 选 A；docs/BLOB_OFFLOAD.md 第 3、4 节；开关 blob_offload 默认关）：
--   · blob_objects：库外对象的登记（安全域、key、长度、SHA-256、状态、核对与备份的时刻）；key 按内容寻址、不可变
--     （<安全域>/<摘要前两位>/<摘要>，B3、B6），同一安全域里同一份内容只登记一行；
--   · blob_manifests：每份数据库备份的对象清单（S3 才写，这一版只建表）；清单一经写下，对象列表与摘要不能改（B11）；
--   · training_blobs 加 storage（db / external，默认 db）与 object_id（库外对象的登记）：这一版只读——看到 external 的行从库外读
--     （开关关着也读，兼容读）；写库外在 S2。
-- 旧表新加的约束、外键先 NOT VALID，795（不在事务里）再 VALIDATE 并建索引。
-- 风险已知：training_blobs 加两列（storage 是常量默认值，不重写表；object_id 没有默认值）；两张新表是空表。不改旧数据。
-- 回滚：docs/rollback/794_blob_offload.down.sql（先执行 795 的）。

CREATE TABLE blob_objects (
  id           bigserial PRIMARY KEY,
  domain       text NOT NULL CHECK (domain IN ('training', 'training-staging', 'oa', 'payroll', 'erp', 'govflow', 'design', 'media')),
  key          text NOT NULL UNIQUE,
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes   bigint NOT NULL CHECK (size_bytes >= 0),
  status       text NOT NULL DEFAULT 'stored' CHECK (status IN ('stored', 'missing', 'corrupt')),
  verified_at  timestamptz,
  backed_up_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (domain, sha256),
  CHECK (key = domain || '/' || substr(sha256, 1, 2) || '/' || sha256)
);
COMMENT ON TABLE blob_objects IS 'QM14 S1：库外对象的登记（docs/BLOB_OFFLOAD.md B6）；key = <安全域>/<摘要前两位>/<摘要>，不可变；长度单位字节；status：stored 在、missing 丢了、corrupt 摘要不对（后台核对写）';
COMMENT ON COLUMN blob_objects.size_bytes IS '对象长度（字节）';
COMMENT ON COLUMN blob_objects.status IS 'stored 在 / missing 丢了 / corrupt 长度或摘要不对（后台核对与 blob-check 写）';
COMMENT ON COLUMN blob_objects.verified_at IS '最近一次后台核对对上的时刻';
COMMENT ON COLUMN blob_objects.backed_up_at IS '最近一次进了备份目标的时刻（S3 写）';

CREATE TABLE blob_manifests (
  id           bigserial PRIMARY KEY,
  backup       text NOT NULL UNIQUE CHECK (char_length(backup) BETWEEN 1 AND 200),
  algorithm    text NOT NULL DEFAULT 'blob-manifest-v1' CHECK (algorithm = 'blob-manifest-v1'),
  object_count integer NOT NULL CHECK (object_count >= 0),
  total_bytes  bigint NOT NULL CHECK (total_bytes >= 0),
  objects      jsonb NOT NULL CHECK (jsonb_typeof(objects) = 'array'),
  digest       text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  verified     boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz
);
COMMENT ON TABLE blob_manifests IS 'QM14：每份数据库备份的对象清单（docs/BLOB_OFFLOAD.md 第 6.1 节，S3 写、S4 的 GC 读）；对象列表与摘要写下以后不能改；total_bytes 单位字节';
COMMENT ON COLUMN blob_manifests.total_bytes IS '清单里对象的总长度（字节）';
COMMENT ON COLUMN blob_manifests.digest IS 'objects 按 key 排序后的 SHA-256';
COMMENT ON COLUMN blob_manifests.expires_at IS '这份备份的保留期到哪天（过了 GC 才不看它）';

CREATE FUNCTION yuzu_blob_manifest_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.backup, NEW.algorithm, NEW.object_count, NEW.total_bytes, NEW.objects, NEW.digest, NEW.created_at)
     IS DISTINCT FROM (OLD.backup, OLD.algorithm, OLD.object_count, OLD.total_bytes, OLD.objects, OLD.digest, OLD.created_at) THEN
    RAISE EXCEPTION '备份的对象清单写下以后不能改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER blob_manifests_immutable BEFORE UPDATE ON blob_manifests
  FOR EACH ROW EXECUTE FUNCTION yuzu_blob_manifest_guard();

ALTER TABLE training_blobs ADD COLUMN IF NOT EXISTS storage text NOT NULL DEFAULT 'db';
ALTER TABLE training_blobs ADD COLUMN IF NOT EXISTS object_id bigint;
ALTER TABLE training_blobs ADD CONSTRAINT training_blobs_storage_check
  CHECK (storage IN ('db', 'external') AND (storage = 'db' OR object_id IS NOT NULL)) NOT VALID;
ALTER TABLE training_blobs ADD CONSTRAINT training_blobs_object_id_fkey FOREIGN KEY (object_id) REFERENCES blob_objects (id) NOT VALID;
COMMENT ON COLUMN training_blobs.storage IS 'QM14：内容放在哪——db 照旧在 training_blob_chunks；external 在库外（object_id 指的对象），开关关着也照这一列读';
COMMENT ON COLUMN training_blobs.object_id IS 'QM14：库外对象的登记（storage = external 时必填）';
