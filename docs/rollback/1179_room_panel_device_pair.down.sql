-- 回滚 1179_room_panel_device_pair.sql：已有包房钟控（mode = 'panel'）配对记录时拒绝自动回滚，避免约束收窄失败。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM guest_massage_devices WHERE mode = 'panel' LIMIT 1) THEN
    RAISE EXCEPTION '已有包房钟控（panel）设备配对记录，拒绝自动回滚 1179_room_panel_device_pair.sql';
  END IF;
END $$;

ALTER TABLE guest_massage_devices DROP CONSTRAINT IF EXISTS guest_massage_devices_mode_chk;
ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_mode_chk CHECK (mode IN ('room', 'lounge'));

COMMENT ON TABLE guest_massage_devices IS '对客按摩 APK（包房按摩 / 休息按摩）的设备（店主 2026-12-23）：每只 APK 一行，凭设备钥匙认出绑在哪个位置；解绑只改状态，历史留着。没有金额列';
COMMENT ON COLUMN guest_massage_devices.mode IS '哪只 APK：room 包房按摩 / lounge 休息按摩（领号时页面报的）';

DELETE FROM schema_migrations WHERE version = '1179_room_panel_device_pair.sql';
