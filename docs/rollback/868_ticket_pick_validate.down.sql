-- 回滚 868_ticket_pick_validate.sql（1206 需求第四批）：只校验过约束，没有要撤的东西（约束随 867 的回滚一起改回）；先回滚它，再回滚 867。
DELETE FROM schema_migrations WHERE version = '868_ticket_pick_validate.sql';
