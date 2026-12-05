-- 回滚 853_ticket_meal_rules_validate.sql（1205-00）：只是校验约束，没有要撤的数据；先回滚它，再回滚 852。
DELETE FROM schema_migrations WHERE version = '853_ticket_meal_rules_validate.sql';
