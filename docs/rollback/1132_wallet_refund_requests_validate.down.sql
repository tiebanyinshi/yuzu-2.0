-- 回滚 1132_wallet_refund_requests_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1131。
DELETE FROM schema_migrations WHERE version = '1132_wallet_refund_requests_validate.sql';
