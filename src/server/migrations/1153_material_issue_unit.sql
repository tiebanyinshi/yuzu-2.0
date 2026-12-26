-- 物料加品牌、领用单位、领用换算（店主 2026-12-26「新建和导入时需要严格按照里面必填和选填的规则来」，门店《SKU 录入》表，docs/ERP_V11.md 第 4.4 节）。
--   · 领用单位空着 = 按库存单位领（已有的物料都是），换算这时只能是 1；
--   · 新建和按《SKU 录入》表导入的必填由服务端拦，不写成约束：以前建的、旧货入库先录后补的没有这两样。
-- 新约束先 NOT VALID，1154 再 VALIDATE。
-- 风险已知：三列都带常量默认值，加列不重写表；不改任何已有数据。
-- 回滚：先 docs/rollback/1154_material_issue_unit_validate.down.sql，再 docs/rollback/1153_material_issue_unit.down.sql。

ALTER TABLE materials
  ADD COLUMN brand text NOT NULL DEFAULT '',
  ADD COLUMN issue_unit text NOT NULL DEFAULT '',
  ADD COLUMN issue_factor_milli bigint NOT NULL DEFAULT 1000;
ALTER TABLE materials
  ADD CONSTRAINT materials_brand_check CHECK (char_length(brand) <= 40) NOT VALID,
  ADD CONSTRAINT materials_issue_unit_check
    CHECK (char_length(issue_unit) <= 8 AND issue_factor_milli > 0 AND (issue_unit <> '' OR issue_factor_milli = 1000)) NOT VALID;
COMMENT ON COLUMN materials.brand IS '品牌（选填）；名称、规格一样，品牌不同的是两样';
COMMENT ON COLUMN materials.issue_unit IS '领用单位：部门领用时习惯说的单位，如「升」；空 = 按库存单位领';
COMMENT ON COLUMN materials.issue_factor_milli IS '领用换算：1 个领用单位合多少库存单位，单位千分之一；领用单位空着时是 1000（即 1）';
