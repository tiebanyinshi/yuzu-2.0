-- 回滚 673_emenu_dish_delete_crops_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 672。
DELETE FROM schema_migrations WHERE version = '673_emenu_dish_delete_crops_validate.sql';
