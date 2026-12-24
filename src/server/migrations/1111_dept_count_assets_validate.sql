-- yuzu:no-transaction
-- 1110_dept_count_assets.sql 的外键与 CHECK 校验（新表没有旧数据，新列都是默认值）。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写。
-- 回滚：docs/rollback/1111_dept_count_assets_validate.down.sql。

ALTER TABLE stock_count_spots VALIDATE CONSTRAINT stock_count_spots_virtual_check;

ALTER TABLE stock_count_assets VALIDATE CONSTRAINT stock_count_assets_count_id_fkey;
ALTER TABLE stock_count_assets VALIDATE CONSTRAINT stock_count_assets_asset_id_fkey;
ALTER TABLE stock_count_assets VALIDATE CONSTRAINT stock_count_assets_virtual_asset_id_fkey;
ALTER TABLE stock_count_assets VALIDATE CONSTRAINT stock_count_assets_place_id_fkey;
ALTER TABLE stock_count_assets VALIDATE CONSTRAINT stock_count_assets_checked_by_fkey;
ALTER TABLE stock_count_assets VALIDATE CONSTRAINT stock_count_assets_resolved_by_fkey;
ALTER TABLE stock_count_assets VALIDATE CONSTRAINT stock_count_assets_state_check;
ALTER TABLE stock_count_assets VALIDATE CONSTRAINT stock_count_assets_checked_check;
ALTER TABLE stock_count_assets VALIDATE CONSTRAINT stock_count_assets_resolved_check;
ALTER TABLE stock_count_assets VALIDATE CONSTRAINT stock_count_assets_text_check;

ALTER TABLE stock_count_reminders VALIDATE CONSTRAINT stock_count_reminders_warehouse_id_fkey;
ALTER TABLE stock_count_reminders VALIDATE CONSTRAINT stock_count_reminders_kind_check;
