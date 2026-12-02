-- 8.3.12 ERP 物品档案（店主 2026-12-02《ERP 模块开发需求文档 V1.1》FR-05、FR-06）：
-- ① 物料的对外条形码：商城等外部渠道用，扫码或手填；与内部编码（materials.code）指同一样物料，两个都能检索；条形码不能重复（不填为空，不参与唯一）。
-- ② 收货单的到货日期：与入库日期（inv_docs.doc_date，默认当天、可改）分开记；选填，旧单为空。
-- 风险已知：只加两个可空的列与一个部分唯一索引（旧数据都为空，建索引不会冲突），不改旧数据。
-- 回滚：docs/rollback/789_erp_barcode_arrival.down.sql。

ALTER TABLE materials ADD COLUMN barcode text;
ALTER TABLE materials ADD CONSTRAINT materials_barcode_ck CHECK (barcode IS NULL OR barcode ~ '^[0-9A-Za-z-]{4,32}$') NOT VALID;
ALTER TABLE materials VALIDATE CONSTRAINT materials_barcode_ck;
CREATE UNIQUE INDEX materials_barcode_uq ON materials (barcode) WHERE barcode IS NOT NULL;
COMMENT ON COLUMN materials.barcode IS '对外条形码（8.3.12 FR-05）：商城等外部渠道用，4–32 位字母、数字或横线；与内部编码 code 指同一样物料，不能重复，不填为空';

ALTER TABLE inv_docs ADD COLUMN arrived_on date;
COMMENT ON COLUMN inv_docs.arrived_on IS '到货日期（8.3.12 FR-06，收货单选填）：与入库日期 doc_date 分开记；旧单为空';
