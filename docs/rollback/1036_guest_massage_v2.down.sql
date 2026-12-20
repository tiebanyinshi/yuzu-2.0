-- 回滚 1036_guest_massage_v2.sql：已有加钟单或带预约时刻的对客按摩单时拒绝自动回滚；先执行 1037 的回滚。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM guest_massage_orders WHERE order_kind = 'extend' OR extend_mode IS NOT NULL OR scheduled_at IS NOT NULL OR target_session_id IS NOT NULL LIMIT 1) THEN
    RAISE EXCEPTION '已有对客按摩加钟或提前预约记录，拒绝自动回滚 1036_guest_massage_v2.sql';
  END IF;
END $$;

ALTER TABLE guest_massage_orders DROP CONSTRAINT IF EXISTS guest_massage_orders_extend_mode_chk;
ALTER TABLE guest_massage_orders DROP CONSTRAINT IF EXISTS guest_massage_orders_order_kind_chk;
ALTER TABLE guest_massage_orders DROP CONSTRAINT IF EXISTS guest_massage_orders_target_session_id_fkey;
ALTER TABLE guest_massage_orders
  DROP COLUMN IF EXISTS target_session_id,
  DROP COLUMN IF EXISTS scheduled_at,
  DROP COLUMN IF EXISTS extend_mode,
  DROP COLUMN IF EXISTS order_kind;

DELETE FROM schema_migrations WHERE version = '1036_guest_massage_v2.sql';
