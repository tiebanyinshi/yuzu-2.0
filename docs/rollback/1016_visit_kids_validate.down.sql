-- 回滚 1016_visit_kids_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1015。
DELETE FROM schema_migrations WHERE version = '1016_visit_kids_validate.sql';
