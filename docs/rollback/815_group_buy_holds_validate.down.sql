-- 回滚 815_group_buy_holds_validate.sql（8.3.34）：只是校验约束，没有要撤的数据；先回滚它，再回滚 814。
DELETE FROM schema_migrations WHERE version = '815_group_buy_holds_validate.sql';
