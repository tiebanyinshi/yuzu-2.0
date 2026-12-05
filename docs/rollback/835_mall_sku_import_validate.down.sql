-- 回滚 835_mall_sku_import_validate.sql（8.3.60）：只是校验三条约束，没有要撤的数据；先回滚它，再回滚 834。
DELETE FROM schema_migrations WHERE version = '835_mall_sku_import_validate.sql';
