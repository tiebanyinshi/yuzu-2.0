-- 回滚 797_blob_offload_batch1.sql（QM14 S6 第 1 批：oa_attachments、erp_files、gf_files 库外存储列与搬运守卫触发器）。
-- 先停服务、先备份；只在回到 S6 第 1 批以前的版本时执行。
-- 任一表仍有 storage = 'external' 或内容列为空的行时拒绝执行：旧程序读不到库外行，
-- 必须先执行 blob-mode off/read --domain <oa|erp|govflow> 与 blob-pull-back --domain <oa|erp|govflow> 搬回库里并核对摘要后再回滚。
-- 不会删除 blob_objects 里的历史登记行与库外对象文件（由 S4 GC 或人工按保留期处理）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM oa_attachments WHERE storage = 'external' OR data IS NULL) THEN
    RAISE EXCEPTION 'oa_attachments 还有放在库外或缺少 data 的行：先 blob-pull-back --domain oa 搬回库里再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM erp_files WHERE storage = 'external' OR data IS NULL) THEN
    RAISE EXCEPTION 'erp_files 还有放在库外或缺少 data 的行：先 blob-pull-back --domain erp 搬回库里再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM gf_files WHERE storage = 'external' OR content IS NULL) THEN
    RAISE EXCEPTION 'gf_files 还有放在库外或缺少 content 的行：先 blob-pull-back --domain govflow 搬回库里再回滚';
  END IF;
END $$;

-- 恢复 gf_files 原只追加触发器与结构
DROP TRIGGER IF EXISTS gf_files_append_only ON gf_files;
CREATE TRIGGER gf_files_append_only BEFORE UPDATE OR DELETE ON gf_files
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
DROP FUNCTION IF EXISTS yuzu_gf_files_guard();
DROP INDEX IF EXISTS gf_files_object_id_fk_idx;
ALTER TABLE gf_files DROP CONSTRAINT IF EXISTS gf_files_object_id_fkey;
ALTER TABLE gf_files DROP CONSTRAINT IF EXISTS gf_files_storage_check;
ALTER TABLE gf_files ALTER COLUMN content SET NOT NULL;
ALTER TABLE gf_files DROP COLUMN IF EXISTS object_id;
ALTER TABLE gf_files DROP COLUMN IF EXISTS storage;
COMMENT ON COLUMN gf_files.content IS NULL;

-- 恢复 erp_files 原只追加触发器与结构
DROP TRIGGER IF EXISTS erp_files_append_only ON erp_files;
CREATE TRIGGER erp_files_append_only BEFORE UPDATE OR DELETE ON erp_files
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
DROP FUNCTION IF EXISTS yuzu_erp_files_guard();
DROP INDEX IF EXISTS erp_files_object_id_fk_idx;
ALTER TABLE erp_files DROP CONSTRAINT IF EXISTS erp_files_object_id_fkey;
ALTER TABLE erp_files DROP CONSTRAINT IF EXISTS erp_files_storage_check;
ALTER TABLE erp_files ALTER COLUMN data SET NOT NULL;
ALTER TABLE erp_files DROP COLUMN IF EXISTS object_id;
ALTER TABLE erp_files DROP COLUMN IF EXISTS storage;
COMMENT ON COLUMN erp_files.data IS NULL;

-- 恢复 oa_attachments 原结构
DROP INDEX IF EXISTS oa_attachments_object_id_fk_idx;
ALTER TABLE oa_attachments DROP CONSTRAINT IF EXISTS oa_attachments_object_id_fkey;
ALTER TABLE oa_attachments DROP CONSTRAINT IF EXISTS oa_attachments_storage_check;
ALTER TABLE oa_attachments ALTER COLUMN data SET NOT NULL;
ALTER TABLE oa_attachments DROP COLUMN IF EXISTS object_id;
ALTER TABLE oa_attachments DROP COLUMN IF EXISTS storage;
COMMENT ON COLUMN oa_attachments.data IS NULL;

-- 清理 blob_offload.domains 中第 1 批安全域开关，保留原有 mode 与其他域设置
UPDATE settings
SET value = CASE
  WHEN value ? 'domains' AND ((value->'domains') - 'oa' - 'erp' - 'govflow') = '{}'::jsonb
    THEN value - 'domains'
  WHEN value ? 'domains'
    THEN jsonb_set(value, '{domains}', (value->'domains') - 'oa' - 'erp' - 'govflow')
  ELSE value
END,
updated_at = now()
WHERE key = 'blob_offload' AND value ? 'domains';

DELETE FROM schema_migrations WHERE version = '797_blob_offload_batch1.sql';
COMMIT;
