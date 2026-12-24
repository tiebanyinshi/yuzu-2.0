-- 回滚 1107_asset_scrap_requests_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1106。
DELETE FROM schema_migrations WHERE version = '1107_asset_scrap_requests_validate.sql';
