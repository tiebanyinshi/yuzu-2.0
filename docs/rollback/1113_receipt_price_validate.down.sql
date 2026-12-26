-- 回滚 1113_receipt_price_validate.sql：约束校验过不用撤，只删登记。接着回滚 1112。
DELETE FROM schema_migrations WHERE version = '1113_receipt_price_validate.sql';
