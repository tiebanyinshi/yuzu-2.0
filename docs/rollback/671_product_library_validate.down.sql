-- 回滚 671_product_library_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 670。
DELETE FROM schema_migrations WHERE version = '671_product_library_validate.sql';
