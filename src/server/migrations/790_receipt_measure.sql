-- 8.3.13 ERP V1.1 FR-02 收货按重量或数量登记（店主 2026-12-02《ERP 模块开发需求文档 V1.1》）：
-- 收货行记下这一条是「按数量」（count，整数）还是「按重量」（weight，带单位、可有小数，单位就是物料的库存单位、要是重量单位），
-- 同一条不混用；汇总按各自的计量方式分别列，不自动换算。旧行为空（按物料是不是称重推断）。
-- 风险已知：只加一个可空的列与一条 CHECK（先 NOT VALID 再 VALIDATE，旧行都为空），不改旧数据；单据行生效后不可改的守护照旧。
-- 回滚：docs/rollback/790_receipt_measure.down.sql。

ALTER TABLE inv_doc_lines ADD COLUMN measure text;
ALTER TABLE inv_doc_lines ADD CONSTRAINT inv_doc_lines_measure_ck CHECK (measure IS NULL OR measure IN ('count', 'weight')) NOT VALID;
ALTER TABLE inv_doc_lines VALIDATE CONSTRAINT inv_doc_lines_measure_ck;
COMMENT ON COLUMN inv_doc_lines.measure IS '收货的计量方式（8.3.13 FR-02）：count 按数量（整数）、weight 按重量（库存单位是重量单位，可有小数）；别的单据与旧行为空';
