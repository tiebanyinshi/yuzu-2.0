-- 回滚 677_canteen_menu_import_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 676。
DELETE FROM schema_migrations WHERE version = '677_canteen_menu_import_validate.sql';
