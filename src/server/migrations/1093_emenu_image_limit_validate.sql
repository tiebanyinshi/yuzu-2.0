-- yuzu:no-transaction
-- 1092_emenu_image_limit.sql 放宽的电子菜单图片单张上限约束（10 MB）的校验：升级前的历史旧图均在 1 MB 以内，照旧满足。
-- 风险已知：只核对 CHECK 约束，不修改数据。
-- 回滚：docs/rollback/1093_emenu_image_limit_validate.down.sql。

ALTER TABLE emenu_images VALIDATE CONSTRAINT emenu_images_size_bytes_check;
