-- yuzu:no-transaction
-- 1153_material_issue_unit.sql 的两条 CHECK 校验（已有的行都是默认值，满足约束）。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写；只读一遍 materials。
-- 回滚：docs/rollback/1154_material_issue_unit_validate.down.sql。

ALTER TABLE materials VALIDATE CONSTRAINT materials_brand_check;
ALTER TABLE materials VALIDATE CONSTRAINT materials_issue_unit_check;
