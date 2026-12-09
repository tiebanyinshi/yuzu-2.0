-- 回滚 884_cost_card_items_validate.sql（成本卡按店主样稿重做）：只校验过约束，没有要撤的东西（约束随 883 的回滚一起改回）；先回滚它，再回滚 883。
DELETE FROM schema_migrations WHERE version = '884_cost_card_items_validate.sql';
