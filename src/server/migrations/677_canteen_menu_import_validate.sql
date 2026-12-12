-- yuzu:no-transaction
-- 676_canteen_menu_import.sql 的外键与 CHECK 校验：升级前的菜单都是手机上保存的，updated_by 都有值、updated_by_staff 都为空。
-- 风险已知：只核对约束，菜单一天几行，一年也就一两千行。
-- 回滚：docs/rollback/677_canteen_menu_import_validate.down.sql。

ALTER TABLE canteen_menus VALIDATE CONSTRAINT canteen_menus_updated_by_staff_fkey;
ALTER TABLE canteen_menus VALIDATE CONSTRAINT canteen_menus_updated_by_one_check;
