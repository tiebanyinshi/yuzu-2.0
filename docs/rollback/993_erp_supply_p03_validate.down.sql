-- 回滚 993_erp_supply_p03_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 992。
DELETE FROM schema_migrations WHERE version = '993_erp_supply_p03_validate.sql';
