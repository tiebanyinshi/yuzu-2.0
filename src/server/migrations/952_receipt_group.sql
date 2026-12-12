-- 收货一次验收几张采购单、逐行选入库仓库（店主 2026-12-12，docs/INBOUND.md 第 7 节，PENDING_DECISIONS IB13–IB16）：
--   同一供应商的几张采购单可以一起验收，明细每行可以选进哪个仓。一张收货单照旧只挂一张采购单、只进一个仓
--   （付款、结算方式、合同、应付、退供应商都按收货单的采购单与仓走，不动），一次提交按「采购单 × 入库仓库」拆成几张收货单，
--   在一个事务里一起生效；同一次提交的几张记同一个 receipt_group（就是那次的操作编号），单据上列出同一次验收的其他几张。
--   以前的单据、只生成一张的为空。只加一个可空的列与一条部分索引，不改现有数据、不加约束。
-- 回滚：docs/rollback/952_receipt_group.down.sql。

ALTER TABLE inv_docs ADD COLUMN receipt_group uuid;
COMMENT ON COLUMN inv_docs.receipt_group IS '同一次验收一起生成的几张收货单（2026-12-12：几张采购单一起验收、逐行选仓，按采购单 × 仓拆单）记同一个值（那次的操作编号）；以前的单据与只生成一张的为空';
CREATE INDEX inv_docs_receipt_group_idx ON inv_docs (receipt_group) WHERE receipt_group IS NOT NULL;
