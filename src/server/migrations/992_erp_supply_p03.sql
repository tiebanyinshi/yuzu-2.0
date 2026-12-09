-- ERP 供应链模块优化 P03（店主 2026-12-09《ERP 供应链模块优化》，设计见 docs/ERP_SUPPLY_1209.md 第 9、11 节）：
--   · 需求 5：采购需求单的每一行可以由申请人写供应商——从供应商档案里选（原有的 supplier_id，集采导入、商城需求已经在用），
--     或者写一段供应商信息（档案里没有的：名称、联系人、电话），选填，最多 100 个字；随需求单走到审核、询价、转采购单，原样显示。
--   · 需求 8：盘点单记下这次盘的库位（物料档案的「库位」，如 J-1；空字符串 = 没填库位的物料）；空数组 = 全部库位（升级前的盘点单都是全部）。
--     盘点差异、盈亏的算法不动，库位只决定这张单盘哪些物料（服务端按物料档案的库位核对，不串库位）。
-- CHECK 先 NOT VALID，993 再 VALIDATE。
-- 风险已知：两处都是加一列带常量默认值的列（PostgreSQL 只改表定义，不重写表），不改现有数据。
-- 回滚：先 docs/rollback/993_erp_supply_p03_validate.down.sql，再 docs/rollback/992_erp_supply_p03.down.sql。

ALTER TABLE purchase_request_lines ADD COLUMN supplier_info text NOT NULL DEFAULT '';
ALTER TABLE purchase_request_lines ADD CONSTRAINT purchase_request_lines_supplier_info_check CHECK (char_length(supplier_info) <= 100) NOT VALID;
COMMENT ON COLUMN purchase_request_lines.supplier_info IS '申请人写的供应商信息（2026-12-09 需求 5）：档案里没有的供应商名称、联系人、电话，选填，最多 100 个字；档案里有的选 supplier_id';

ALTER TABLE inv_docs ADD COLUMN count_locations text[] NOT NULL DEFAULT '{}';
ALTER TABLE inv_docs ADD CONSTRAINT inv_docs_count_locations_check
  CHECK (cardinality(count_locations) <= 50 AND (doc_type = 'count' OR cardinality(count_locations) = 0)) NOT VALID;
COMMENT ON COLUMN inv_docs.count_locations IS '盘点单这次盘的库位（2026-12-09 需求 8）：物料档案的库位文字，空字符串 = 没填库位的物料；空数组 = 全部库位；别的单据为空数组';
