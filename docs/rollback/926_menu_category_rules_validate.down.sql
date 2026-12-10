-- 回滚 926_menu_category_rules_validate.sql：校验过的约束不用改回 NOT VALID，只删掉这一条迁移记录（925 回滚时连约束一起删）。
BEGIN;
DELETE FROM schema_migrations WHERE version = '926_menu_category_rules_validate.sql';
COMMIT;
