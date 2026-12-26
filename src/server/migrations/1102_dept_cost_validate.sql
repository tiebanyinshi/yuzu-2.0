-- yuzu:no-transaction
-- 1101_dept_cost.sql 的两条 CHECK 校验（新列全为空）。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写；只读一遍 virtual_assets 与 asset_cards。
-- 回滚：docs/rollback/1102_dept_cost_validate.down.sql。

ALTER TABLE virtual_assets VALIDATE CONSTRAINT virtual_assets_planned_months_check;
ALTER TABLE asset_cards VALIDATE CONSTRAINT asset_cards_useful_months_check;
