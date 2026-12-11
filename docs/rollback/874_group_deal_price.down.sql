-- 回滚 874_group_deal_price.sql（团队套餐每人优惠价与预订总价确认单 第一期，店主 2026-12-11）。先回滚 875；先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：套餐的每人优惠价、预订的每人成交价、保底人数与附加优惠。这一期结账不按它们算（照旧按账单），回滚不影响已结的账；
-- 已经发给负责人的确认单照它们写的，回滚前把要留的确认单另存。
BEGIN;
ALTER TABLE group_bookings DROP CONSTRAINT IF EXISTS group_bookings_extras_check;
ALTER TABLE group_bookings DROP CONSTRAINT IF EXISTS group_bookings_min_count_check;
ALTER TABLE group_bookings DROP CONSTRAINT IF EXISTS group_bookings_deal_price_check;
ALTER TABLE group_packages DROP CONSTRAINT IF EXISTS group_packages_deal_price_check;
ALTER TABLE group_bookings DROP COLUMN IF EXISTS extras;
ALTER TABLE group_bookings DROP COLUMN IF EXISTS min_count;
ALTER TABLE group_bookings DROP COLUMN IF EXISTS deal_price_cents;
ALTER TABLE group_packages DROP COLUMN IF EXISTS deal_price_cents;
DELETE FROM schema_migrations WHERE version = '874_group_deal_price.sql';
COMMIT;
