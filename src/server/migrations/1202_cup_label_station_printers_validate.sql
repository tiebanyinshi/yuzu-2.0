-- yuzu:no-transaction
-- 1201_cup_label_station_printers.sql 的外键校验（新表与新增可空列均无存量违例数据）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据；VALIDATE 不锁写冲突。
-- 回滚：docs/rollback/1202_cup_label_station_printers_validate.down.sql。

ALTER TABLE cup_label_station_printers VALIDATE CONSTRAINT cup_label_station_printers_store_id_fkey;
ALTER TABLE cup_label_station_printers VALIDATE CONSTRAINT cup_label_station_printers_station_id_fkey;
ALTER TABLE cup_label_station_printers VALIDATE CONSTRAINT cup_label_station_printers_device_id_fkey;
ALTER TABLE cup_label_station_printers VALIDATE CONSTRAINT cup_label_station_printers_updated_by_fkey;

ALTER TABLE cup_label_tickets VALIDATE CONSTRAINT cup_label_tickets_station_id_fkey;
