-- 回滚 794_blob_offload.sql（QM14 S1 附件存到库外的兼容层；先执行 795_blob_offload_validate.down.sql，单独执行这一份也一并撤掉 795）。
-- 先停服务、先备份；只在回到 S1 以前的版本时执行。
-- 有 storage = 'external' 的培训内容时拒绝执行：那几个文件只在库外，旧程序读不到——先用 blob-pull-back（S2）搬回库里、核对摘要再回滚
-- （docs/BLOB_OFFLOAD.md 第 4.3 节）。S1 这一版不写库外，正常不会有。
-- 会丢掉：库外对象的登记与备份的对象清单（S1 这一版都不写）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM training_blobs WHERE storage = 'external') THEN
    RAISE EXCEPTION '还有放在库外的培训内容：先 blob-pull-back 搬回库里再回滚';
  END IF;
END $$;
DROP INDEX IF EXISTS training_blobs_object_id_fk_idx;
DROP INDEX IF EXISTS blob_objects_verify_idx;
ALTER TABLE training_blobs DROP CONSTRAINT IF EXISTS training_blobs_object_id_fkey;
ALTER TABLE training_blobs DROP CONSTRAINT IF EXISTS training_blobs_storage_check;
ALTER TABLE training_blobs DROP COLUMN IF EXISTS object_id;
ALTER TABLE training_blobs DROP COLUMN IF EXISTS storage;
DROP TABLE IF EXISTS blob_manifests;
DROP FUNCTION IF EXISTS yuzu_blob_manifest_guard();
DROP TABLE IF EXISTS blob_objects;
DELETE FROM settings WHERE key = 'blob_offload';
DELETE FROM schema_migrations WHERE version IN ('794_blob_offload.sql', '795_blob_offload_validate.sql');
COMMIT;
