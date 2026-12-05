-- 回滚 798_blob_offload_batch2.sql（QM14 S6 第 2 批：oa_payroll_files、design_asset_versions、emenu_images、studio_assets、technician_photos）。
-- 先停服务、先备份；只在回到 S6 第 2 批以前的版本时执行。
-- 任一表仍有 storage = 'external' 或内容列为空的行时拒绝执行：旧程序读不到库外行，
-- 必须先执行 blob-mode off/read --domain <payroll|design|media> 与 blob-pull-back --domain <payroll|design|media> 搬回库里并核对摘要后再回滚。
-- 不会删除 blob_objects 里的历史登记行与库外对象文件（由 S4 GC 或人工按保留期处理）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM oa_payroll_files WHERE storage = 'external' OR ciphertext IS NULL) THEN
    RAISE EXCEPTION 'oa_payroll_files 还有放在库外或缺少 ciphertext 的行：先 blob-pull-back --domain payroll 搬回库里再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM design_asset_versions WHERE storage = 'external' OR data IS NULL) THEN
    RAISE EXCEPTION 'design_asset_versions 还有放在库外或缺少 data 的行：先 blob-pull-back --domain design 搬回库里再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM emenu_images WHERE storage = 'external' OR data IS NULL) THEN
    RAISE EXCEPTION 'emenu_images 还有放在库外或缺少 data 的行：先 blob-pull-back --domain media 搬回库里再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM studio_assets WHERE storage = 'external' OR data IS NULL) THEN
    RAISE EXCEPTION 'studio_assets 还有放在库外或缺少 data 的行：先 blob-pull-back --domain media 搬回库里再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM technician_photos WHERE storage = 'external' OR data IS NULL) THEN
    RAISE EXCEPTION 'technician_photos 还有放在库外或缺少 data 的行：先 blob-pull-back --domain media 搬回库里再回滚';
  END IF;
END $$;

-- 恢复 technician_photos 原只追加触发器与结构
DROP TRIGGER IF EXISTS technician_photos_append_only ON technician_photos;
CREATE TRIGGER technician_photos_append_only BEFORE UPDATE OR DELETE ON technician_photos
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
DROP FUNCTION IF EXISTS yuzu_technician_photos_guard();
DROP INDEX IF EXISTS technician_photos_object_id_fk_idx;
ALTER TABLE technician_photos DROP CONSTRAINT IF EXISTS technician_photos_object_id_fkey;
ALTER TABLE technician_photos DROP CONSTRAINT IF EXISTS technician_photos_storage_check;
ALTER TABLE technician_photos ALTER COLUMN data SET NOT NULL;
ALTER TABLE technician_photos DROP COLUMN IF EXISTS object_id;
ALTER TABLE technician_photos DROP COLUMN IF EXISTS storage;
COMMENT ON COLUMN technician_photos.data IS NULL;

-- 恢复 studio_assets 原只追加触发器与结构
DROP TRIGGER IF EXISTS studio_assets_append_only ON studio_assets;
CREATE TRIGGER studio_assets_append_only BEFORE UPDATE OR DELETE ON studio_assets
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
DROP FUNCTION IF EXISTS yuzu_studio_assets_guard();
DROP INDEX IF EXISTS studio_assets_object_id_fk_idx;
ALTER TABLE studio_assets DROP CONSTRAINT IF EXISTS studio_assets_object_id_fkey;
ALTER TABLE studio_assets DROP CONSTRAINT IF EXISTS studio_assets_storage_check;
ALTER TABLE studio_assets ALTER COLUMN data SET NOT NULL;
ALTER TABLE studio_assets DROP COLUMN IF EXISTS object_id;
ALTER TABLE studio_assets DROP COLUMN IF EXISTS storage;
COMMENT ON COLUMN studio_assets.data IS NULL;

-- 恢复 emenu_images 原只追加触发器与结构
DROP TRIGGER IF EXISTS emenu_images_append_only ON emenu_images;
CREATE TRIGGER emenu_images_append_only BEFORE UPDATE OR DELETE ON emenu_images
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
DROP FUNCTION IF EXISTS yuzu_emenu_images_guard();
DROP INDEX IF EXISTS emenu_images_object_id_fk_idx;
ALTER TABLE emenu_images DROP CONSTRAINT IF EXISTS emenu_images_object_id_fkey;
ALTER TABLE emenu_images DROP CONSTRAINT IF EXISTS emenu_images_storage_check;
ALTER TABLE emenu_images ALTER COLUMN data SET NOT NULL;
ALTER TABLE emenu_images DROP COLUMN IF EXISTS object_id;
ALTER TABLE emenu_images DROP COLUMN IF EXISTS storage;
COMMENT ON COLUMN emenu_images.data IS NULL;

-- 恢复 design_asset_versions 原只追加触发器与结构（复用既有 yuzu_design_append_only）
DROP TRIGGER IF EXISTS design_asset_versions_guard ON design_asset_versions;
CREATE TRIGGER design_asset_versions_guard BEFORE UPDATE OR DELETE ON design_asset_versions
  FOR EACH ROW EXECUTE FUNCTION yuzu_design_append_only();
DROP FUNCTION IF EXISTS yuzu_design_asset_versions_guard();
DROP INDEX IF EXISTS design_asset_versions_object_id_fk_idx;
ALTER TABLE design_asset_versions DROP CONSTRAINT IF EXISTS design_asset_versions_object_id_fkey;
ALTER TABLE design_asset_versions DROP CONSTRAINT IF EXISTS design_asset_versions_storage_check;
ALTER TABLE design_asset_versions ALTER COLUMN data SET NOT NULL;
ALTER TABLE design_asset_versions DROP COLUMN IF EXISTS object_id;
ALTER TABLE design_asset_versions DROP COLUMN IF EXISTS storage;
COMMENT ON COLUMN design_asset_versions.data IS NULL;

-- 恢复 oa_payroll_files 原结构
DROP INDEX IF EXISTS oa_payroll_files_object_id_fk_idx;
ALTER TABLE oa_payroll_files DROP CONSTRAINT IF EXISTS oa_payroll_files_object_id_fkey;
ALTER TABLE oa_payroll_files DROP CONSTRAINT IF EXISTS oa_payroll_files_storage_check;
ALTER TABLE oa_payroll_files ALTER COLUMN ciphertext SET NOT NULL;
ALTER TABLE oa_payroll_files DROP COLUMN IF EXISTS object_id;
ALTER TABLE oa_payroll_files DROP COLUMN IF EXISTS storage;
COMMENT ON COLUMN oa_payroll_files.ciphertext IS NULL;

-- 清理 blob_offload.domains 中第 2 批安全域开关，保留原有 mode 与其他域设置
UPDATE settings
SET value = CASE
  WHEN value ? 'domains' AND ((value->'domains') - 'payroll' - 'design' - 'media') = '{}'::jsonb
    THEN value - 'domains'
  WHEN value ? 'domains'
    THEN jsonb_set(value, '{domains}', (value->'domains') - 'payroll' - 'design' - 'media')
  ELSE value
END,
updated_at = now()
WHERE key = 'blob_offload' AND value ? 'domains';

DELETE FROM schema_migrations WHERE version = '798_blob_offload_batch2.sql';
COMMIT;
