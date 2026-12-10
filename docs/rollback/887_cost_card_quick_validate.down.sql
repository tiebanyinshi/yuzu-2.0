-- 回滚 887_cost_card_quick_validate.sql（成本卡第三次开发）：只校验过约束，没有要撤的东西（约束随 886 的回滚一起改回）；先回滚它，再回滚 886。
DELETE FROM schema_migrations WHERE version = '887_cost_card_quick_validate.sql';
