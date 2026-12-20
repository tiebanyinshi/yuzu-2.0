-- 回滚 1008_party_usage_price.sql：去掉使用单的价格表快照两列。
-- 已经有带快照的使用单时中止：去掉以后结束、对账都算不了；先在 5e-3a 回退的版本上结束这些使用单并确认历史行不用再算，再回滚。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM space_usages WHERE price IS NOT NULL) THEN
    RAISE EXCEPTION '已经有按价格表开的轰趴房使用单，不能回滚';
  END IF;
END $$;
ALTER TABLE space_usages DROP COLUMN IF EXISTS price_tier_hours;
ALTER TABLE space_usages DROP COLUMN IF EXISTS price;
DELETE FROM schema_migrations WHERE version = '1008_party_usage_price.sql';
