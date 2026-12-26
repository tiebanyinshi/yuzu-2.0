-- 回滚 1154_material_issue_unit_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1153。
BEGIN;
DELETE FROM schema_migrations WHERE version = '1154_material_issue_unit_validate.sql';
COMMIT;
