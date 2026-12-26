-- 回滚 1087_guest_massage_devices.sql：已经有绑过位置的对客按摩设备时中止（回滚后这些电视要回到登录绑定的旧做法，先在后台解绑并确认）。
-- 只领过号、没绑过的行可以直接删（不影响任何单据）。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM guest_massage_devices WHERE bound_at IS NOT NULL LIMIT 1) THEN
    RAISE EXCEPTION '已有绑过位置的对客按摩设备，拒绝自动回滚 1087_guest_massage_devices.sql';
  END IF;
END $$;

DROP TABLE IF EXISTS guest_massage_devices;
DELETE FROM schema_migrations WHERE version = '1087_guest_massage_devices.sql';
