-- 电子菜单与菜品图片单张上限放宽至 10 MB（店主 2026-12-24 拍板方案 A，docs/PENDING_DECISIONS.md）：
-- 品牌部上传的高清原图（JPG / PNG / WebP）在 10 MB 以内原样直传，不再强制压缩至 1600px / 1 MB，以还原原图清晰度；
-- 历史已入库的旧图数据不动。
-- emenu_images_size_bytes_check 放宽为 BETWEEN 1 AND 10485760（10 MB），先 NOT VALID，1093 再 VALIDATE。
-- 风险已知：仅放宽一条 CHECK 上限（1 MB → 10 MB），不加列、不改已有行，历史 1 MB 以内图片全部满足新约束。
-- 回滚：先执行 docs/rollback/1093_emenu_image_limit_validate.down.sql，再执行 docs/rollback/1092_emenu_image_limit.down.sql
-- （回滚前须确保库中不存在大于 1 MB 的 emenu_images 记录）。

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'emenu_images'::regclass AND conname = 'emenu_images_size_bytes_check'
  ) THEN
    RAISE EXCEPTION '原来的电子菜单图片大小约束 emenu_images_size_bytes_check 不存在';
  END IF;
  ALTER TABLE emenu_images DROP CONSTRAINT emenu_images_size_bytes_check;
  ALTER TABLE emenu_images ADD CONSTRAINT emenu_images_size_bytes_check
    CHECK (size_bytes BETWEEN 1 AND 10485760) NOT VALID;
END $$;

COMMENT ON COLUMN emenu_images.size_bytes IS '图片字节数（单张上限 10 MB，迁移 1092 放宽以保留原图清晰度；历史旧图不动）';
