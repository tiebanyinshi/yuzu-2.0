-- 回滚 676_canteen_menu_import.sql：去掉后台导入的经办人一列，updated_by 改回 NOT NULL（先回滚 677）。
-- 已经有后台导入的菜单（updated_by 为空）时中止：那几份菜单没有饭卡经办人，改回 NOT NULL 会失败；
-- 先在员工小程序「厨房」里把它们各保存一次（记回饭卡），或者店主同意后删掉那几份再回滚。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM canteen_menus WHERE updated_by IS NULL) THEN
    RAISE EXCEPTION '有后台导入、还没在手机上保存过的菜单（updated_by 为空），不能回滚 676：先在员工小程序「厨房」里保存一次';
  END IF;
END $$;
DROP INDEX IF EXISTS canteen_menus_updated_by_staff_fk_idx;
ALTER TABLE canteen_menus DROP CONSTRAINT IF EXISTS canteen_menus_updated_by_one_check;
ALTER TABLE canteen_menus DROP CONSTRAINT IF EXISTS canteen_menus_updated_by_staff_fkey;
ALTER TABLE canteen_menus DROP COLUMN IF EXISTS updated_by_staff;
ALTER TABLE canteen_menus ALTER COLUMN updated_by SET NOT NULL;
-- 676 给原有的 updated_by 一列加了注释（090 建表时没有），一起去掉：回到 676 以前的样子（tests/db-review-rollback.test.ts 核对注释清空）
COMMENT ON COLUMN canteen_menus.updated_by IS NULL;
DELETE FROM schema_migrations WHERE version = '676_canteen_menu_import.sql';
