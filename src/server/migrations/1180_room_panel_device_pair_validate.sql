-- yuzu:no-transaction
-- 包房钟控 APK 免账号登录 6 位设备码后台匹配（1179）：非事务核验 guest_massage_devices_mode_chk（不堵读写）。
-- 回滚：docs/rollback/1180_room_panel_device_pair_validate.down.sql。

ALTER TABLE guest_massage_devices VALIDATE CONSTRAINT guest_massage_devices_mode_chk;
