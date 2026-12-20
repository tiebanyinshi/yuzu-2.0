-- 回滚 1029_guest_massage_apk.sql：已有权限卡绑定、解锁记录或对客按摩下单记录时拒绝回滚。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM guest_massage_orders LIMIT 1)
     OR EXISTS (SELECT 1 FROM guest_massage_unlocks LIMIT 1)
     OR EXISTS (SELECT 1 FROM massage_unlock_cards LIMIT 1) THEN
    RAISE EXCEPTION '已有对客按摩权限卡或下单数据，拒绝自动回滚 1029_guest_massage_apk.sql';
  END IF;
END $$;

DROP TABLE IF EXISTS guest_massage_orders;
DROP TABLE IF EXISTS guest_massage_unlocks;
DROP TABLE IF EXISTS massage_unlock_cards;
DELETE FROM schema_migrations WHERE version = '1029_guest_massage_apk.sql';
