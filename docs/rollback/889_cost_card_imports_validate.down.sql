-- 回滚 889_cost_card_imports_validate.sql（成本卡导入加后台页面入口）：只校验过约束，没有要撤的东西（约束随 888 的回滚一起改回）；先回滚它，再回滚 888。
DELETE FROM schema_migrations WHERE version = '889_cost_card_imports_validate.sql';
