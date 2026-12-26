-- 回滚 1118_request_holds_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1117。
DELETE FROM schema_migrations WHERE version = '1118_request_holds_validate.sql';
