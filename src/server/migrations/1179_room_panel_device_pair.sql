-- 包房钟控 APK 接入免账号登录 6 位设备码后台匹配（店主 2026-12-28，设计 docs/ROOM_TERMINAL.md 第 11 / 12 节）：
--   复用 guest_massage_devices 的设备钥匙摘要、6 位设备码（终端号）、同位置多 APK 共存与后台绑定/解绑机制；
--   增量扩展 guest_massage_devices_mode_chk 约束，在原约束上追加 mode = 'panel'（包房钟控），先 NOT VALID，
--   校验放在 1180_room_panel_device_pair_validate.sql（非事务 VALIDATE，不堵读写）。
--   与对客按摩双 APK（room / lounge，Cookie yuzu_gm_device，仅认 /api/room-terminal/guest-massage/*）严格路径与模式隔离：
--   包房钟控（panel）仅认独立 Cookie yuzu_panel_device 与 /api/room-terminal/*（不含 guest-massage）。
-- 风险已知：仅放宽已有 CHECK 约束（先 NOT VALID）并更新表与 mode 列注释，不修改已有表结构与历史数据。
-- 回滚：先执行 docs/rollback/1180_room_panel_device_pair_validate.down.sql，再执行 docs/rollback/1179_room_panel_device_pair.down.sql（已有 panel 记录时中止）。

DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'guest_massage_devices'::regclass AND conname = 'guest_massage_devices_mode_chk';
  IF expression IS NULL THEN RAISE EXCEPTION '原 guest_massage_devices_mode_chk 约束不存在'; END IF;
  IF expression NOT LIKE '%panel%' THEN
    ALTER TABLE guest_massage_devices DROP CONSTRAINT guest_massage_devices_mode_chk;
    EXECUTE format(
      'ALTER TABLE guest_massage_devices ADD CONSTRAINT guest_massage_devices_mode_chk CHECK ((%s) OR mode = ''panel'') NOT VALID',
      expression
    );
  END IF;
END $$;

COMMENT ON TABLE guest_massage_devices IS '免登录 6 位设备码配对设备（对客按摩双 APK 与包房钟控面板，店主 2026-12-23 / 2026-12-28）：每只 APK 一行，凭设备钥匙认出绑在哪个位置；解绑只改状态，历史留着。没有金额列';
COMMENT ON COLUMN guest_massage_devices.mode IS '哪只 APK：room 包房按摩 / lounge 休息按摩 / panel 包房钟控（领号时设备报的）';
