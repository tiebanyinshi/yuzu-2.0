-- 回滚 1134_wallet_lots_hold_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1133。
DELETE FROM schema_migrations WHERE version = '1134_wallet_lots_hold_validate.sql';
