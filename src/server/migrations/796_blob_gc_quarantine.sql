-- QM14 S4 附件存到库外 · 隔离区与 GC（docs/BLOB_OFFLOAD.md 第 6.3 节、docs/BLOB_OFFLOAD_S3_S7.md 第 5 节；开关 blob_gc 默认关）：
--   · blob_objects.status 放宽约束，新增 quarantined（已移入隔离区）、deleted（隔离期满已清理），先 NOT VALID 再 VALIDATE；
--   · blob_gc_quarantine：记录每一个进入同卷 .quarantine/<key> 的对象（含已登记对象与卷上超 24 小时的未登记孤儿文件），
--     保留拿回（restored）与真删（purged）全过程留痕（删对象不删登记行）；同一 key 同时最多一条 status = 'quarantined'。
-- 风险已知：仅放宽 blob_objects.status 枚举约束并新建空表 blob_gc_quarantine，不改不删已有数据。
-- 回滚：docs/rollback/796_blob_gc_quarantine.down.sql（隔离区里还有对象时拒绝执行）。

ALTER TABLE blob_objects DROP CONSTRAINT IF EXISTS blob_objects_status_check;
ALTER TABLE blob_objects ADD CONSTRAINT blob_objects_status_check
  CHECK (status IN ('stored', 'missing', 'corrupt', 'quarantined', 'deleted')) NOT VALID;
ALTER TABLE blob_objects VALIDATE CONSTRAINT blob_objects_status_check;

COMMENT ON TABLE blob_objects IS 'QM14 S1/S4：库外对象的登记（docs/BLOB_OFFLOAD.md B6/B12）；key = <安全域>/<摘要前两位>/<摘要>，不可变；长度单位字节；status：stored 在、missing 丢了、corrupt 摘要不对、quarantined 已移入隔离区、deleted 隔离期满已真删';
COMMENT ON COLUMN blob_objects.status IS 'stored 在 / missing 丢了 / corrupt 长度或摘要不对 / quarantined 已进隔离区 / deleted 隔离期满已清理';

CREATE TABLE blob_gc_quarantine (
  id              bigserial PRIMARY KEY,
  object_id       bigint REFERENCES blob_objects (id),
  domain          text NOT NULL CHECK (domain IN ('training', 'training-staging', 'oa', 'payroll', 'erp', 'govflow', 'design', 'media')),
  key             text NOT NULL,
  sha256          text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes      bigint NOT NULL CHECK (size_bytes >= 0),
  status          text NOT NULL DEFAULT 'quarantined' CHECK (status IN ('quarantined', 'restored', 'purged')),
  reason          text NOT NULL CHECK (reason IN ('unreferenced', 'orphan_file')),
  quarantined_at  timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  quarantined_by  bigint REFERENCES staff (id),
  restored_at     timestamptz,
  restored_by     bigint REFERENCES staff (id),
  restore_reason  text,
  purged_at       timestamptz,
  purged_by       bigint REFERENCES staff (id),
  CHECK (key = domain || '/' || substr(sha256, 1, 2) || '/' || sha256),
  CHECK (expires_at >= quarantined_at),
  CHECK ((status = 'restored') = (restored_at IS NOT NULL)),
  CHECK ((status = 'purged') = (purged_at IS NOT NULL))
);

CREATE UNIQUE INDEX blob_gc_quarantine_active_key_idx ON blob_gc_quarantine (key) WHERE status = 'quarantined';
CREATE INDEX blob_gc_quarantine_object_id_fk_idx ON blob_gc_quarantine (object_id) WHERE object_id IS NOT NULL;
CREATE INDEX blob_gc_quarantine_due_idx ON blob_gc_quarantine (expires_at, id) WHERE status = 'quarantined';

COMMENT ON TABLE blob_gc_quarantine IS 'QM14 S4：库外附件 GC 隔离区台账（docs/BLOB_OFFLOAD.md 第 6.3 节）；同时满足四条件才移入同卷 .quarantine/<key>，隔离期满再查一遍才真删，真删后保留台账行（不删行）';
COMMENT ON COLUMN blob_gc_quarantine.object_id IS '关联的 blob_objects 编号；卷上未登记的孤儿文件（orphan_file）为空';
COMMENT ON COLUMN blob_gc_quarantine.size_bytes IS '对象长度（字节）';
COMMENT ON COLUMN blob_gc_quarantine.status IS 'quarantined 在隔离区 / restored 已原样拿回 / purged 期满已真删';
COMMENT ON COLUMN blob_gc_quarantine.reason IS '进隔离区原因：unreferenced 无业务引用且满足四条件 / orphan_file 卷上超 24 小时未登记孤儿文件';
COMMENT ON COLUMN blob_gc_quarantine.expires_at IS '隔离期满时刻（默认 7 天后；期满再核对四条件才真删）';
COMMENT ON COLUMN blob_gc_quarantine.restore_reason IS '拿回原因：manual 人工拿回 / re_referenced 期满前重新被引用自动拿回 / in_backup_manifest / in_flight_upload';
