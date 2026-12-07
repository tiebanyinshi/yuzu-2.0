-- 回滚 870_ticket_hours_validate.sql（门票 12 / 24 小时拆成两种票种）：只校验过约束，没有要撤的东西（约束随 869 的回滚一起删）；先回滚它，再回滚 869。
DELETE FROM schema_migrations WHERE version = '870_ticket_hours_validate.sql';
