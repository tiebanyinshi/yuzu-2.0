-- 回滚 863_cost_cards_validate.sql（成本卡系统第一批）：只校验过约束，没有要撤的东西（约束随 862 的回滚一起改回）；先回滚它，再回滚 862。
DELETE FROM schema_migrations WHERE version = '863_cost_cards_validate.sql';
