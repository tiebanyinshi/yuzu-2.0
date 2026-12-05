-- 回滚 796_blob_gc_quarantine.sql（QM14 S4 附件库外 GC 隔离区）。
-- 先停服务、先备份；只在回到 S4 以前的版本时执行。
-- 隔离区里还有对象（status = 'quarantined'）时拒绝执行：先用 blob-gc-restore 拿回或等隔离期满处理完再回滚。
-- 若已有标为 deleted 的对象记录，同样拒绝执行，避免恢复旧版状态约束失败。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM blob_gc_quarantine WHERE status = 'quarantined')
     OR EXISTS (SELECT 1 FROM blob_objects WHERE status = 'quarantined') THEN
    RAISE EXCEPTION '隔离区里还有库外对象：先用 blob-gc-restore 拿回或处理完再回滚 796';
  END IF;
  IF EXISTS (SELECT 1 FROM blob_objects WHERE status = 'deleted') THEN
    RAISE EXCEPTION 'blob_objects 中已有已清理（deleted）的对象登记，不能直接回滚回 794 状态约束';
  END IF;
END $$;
DROP INDEX IF EXISTS blob_gc_quarantine_due_idx;
DROP INDEX IF EXISTS blob_gc_quarantine_object_id_fk_idx;
DROP INDEX IF EXISTS blob_gc_quarantine_active_key_idx;
DROP TABLE IF EXISTS blob_gc_quarantine;
ALTER TABLE blob_objects DROP CONSTRAINT IF EXISTS blob_objects_status_check;
ALTER TABLE blob_objects ADD CONSTRAINT blob_objects_status_check CHECK (status IN ('stored', 'missing', 'corrupt'));
COMMENT ON TABLE blob_objects IS 'QM14 S1：库外对象的登记（docs/BLOB_OFFLOAD.md B6）；key = <安全域>/<摘要前两位>/<摘要>，不可变；长度单位字节；status：stored 在、missing 丢了、corrupt 摘要不对（后台核对写）';
COMMENT ON COLUMN blob_objects.status IS 'stored 在 / missing 丢了 / corrupt 长度或摘要不对（后台核对与 blob-check 写）';
DELETE FROM settings WHERE key = 'blob_gc';
DELETE FROM schema_migrations WHERE version = '796_blob_gc_quarantine.sql';
COMMIT;
