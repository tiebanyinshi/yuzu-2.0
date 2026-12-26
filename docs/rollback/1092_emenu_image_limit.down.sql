-- 回滚 1092_emenu_image_limit.sql：将 emenu_images 单张上限收回至 1 MB（先回滚 1093）。
-- 若已存入超过 1 MB 的新图，下面加约束会失败且整段回滚不生效，不会丢数据。
DO $$
BEGIN
  ALTER TABLE emenu_images DROP CONSTRAINT IF EXISTS emenu_images_size_bytes_check;
  ALTER TABLE emenu_images ADD CONSTRAINT emenu_images_size_bytes_check CHECK (size_bytes BETWEEN 1 AND 1048576);
  COMMENT ON COLUMN emenu_images.size_bytes IS NULL;
  DELETE FROM schema_migrations WHERE version = '1092_emenu_image_limit.sql';
END $$;
