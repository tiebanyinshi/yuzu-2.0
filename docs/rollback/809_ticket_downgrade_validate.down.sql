-- 回滚 809_ticket_downgrade_validate.sql（8.3.31）：只是校验约束，没有要撤的数据；先回滚它，再回滚 808。
DELETE FROM schema_migrations WHERE version = '809_ticket_downgrade_validate.sql';
