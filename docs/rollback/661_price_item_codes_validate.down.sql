-- 回滚 661_price_item_codes_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 660。
DELETE FROM schema_migrations WHERE version = '661_price_item_codes_validate.sql';
