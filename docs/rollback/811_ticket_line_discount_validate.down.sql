-- 回滚 811_ticket_line_discount_validate.sql（8.3.32）：只是校验约束，没有要撤的数据；先回滚它，再回滚 810。
DELETE FROM schema_migrations WHERE version = '811_ticket_line_discount_validate.sql';
