-- 回滚 881_cost_cards_validate.sql（成本卡系统第一批）：只校验过约束，没有要撤的东西（约束随 880 的回滚一起改回）；先回滚它，再回滚 880。
DELETE FROM schema_migrations WHERE version = '881_cost_cards_validate.sql';
