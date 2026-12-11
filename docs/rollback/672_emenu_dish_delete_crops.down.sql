-- 回滚 672_emenu_dish_delete_crops.sql：去掉菜的删除标记与每页的裁切（先回滚 673）。
-- 删掉过的菜照旧是停用的（不改数据）；要用的在「菜品图文」里点开、勾上在用。每页的裁切丢掉，平板照工作台里的裁切画。
ALTER TABLE emenu_pages DROP CONSTRAINT IF EXISTS emenu_pages_crops_check;
ALTER TABLE emenu_pages DROP COLUMN IF EXISTS crops;
DROP INDEX IF EXISTS emenu_dishes_deleted_by_fk_idx;
ALTER TABLE emenu_dishes DROP CONSTRAINT IF EXISTS emenu_dishes_deleted_check;
ALTER TABLE emenu_dishes DROP CONSTRAINT IF EXISTS emenu_dishes_deleted_by_fkey;
ALTER TABLE emenu_dishes DROP COLUMN IF EXISTS deleted_by;
ALTER TABLE emenu_dishes DROP COLUMN IF EXISTS deleted_at;
DELETE FROM schema_migrations WHERE version = '672_emenu_dish_delete_crops.sql';
