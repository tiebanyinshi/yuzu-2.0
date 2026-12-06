-- 1206-01 收银台补单的按摩项目不进「待派钟」（店主 2026-12-06《1206 需求》第 1 条：「收银台-补单 下单按摩项目后，不应该是在待派钟，
-- 因为客人已经准备买单离场不需要安排项目了」）：
--   · 手牌账单明细加「只记账、不派钟」no_dispatch，默认 false（升级前的明细都按 false，与升级前一样）；
--   · 收银台补单挂上的要技师的项目、没选技师的写 true：钟房「待派钟」不列、不能补派（服务端核对），技师业绩照旧归「未指定技师」。
-- 风险已知：只加一列（有默认值，不重写表），不加约束、不改已有数据；回滚见 docs/rollback/862_bill_line_no_dispatch.down.sql。

ALTER TABLE bill_lines ADD COLUMN no_dispatch boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN bill_lines.no_dispatch IS '只记账、不派钟（1206-01）：收银台补单挂上的要技师的项目、没选技师的为 true——不进钟房「待派钟」、不能补派；其余为 false';
