-- 8.3.91 技师挂牌（店主 2026-12-05 需求 1205-10「技师管理的编辑技师页面，增加一个挂牌和未挂牌选项，挂牌后可选择能做那些项目……
-- 未挂牌技师不可以参加上牌和排班」）：
--   · 技师名册加「挂牌」listed，默认 true（升级前的技师都按挂牌，与升级前一样能上牌、排班、派钟）；
--   · 设为未挂牌的不能上牌、不能排班（排休、清空照旧可以）、不能派钟，都由服务端在加锁后核对（docs/LOCKING.md 钟房一节）。
-- 风险已知：只加一列（有默认值），不加约束、不改已有数据；回滚见 docs/rollback/850_technician_listed.down.sql。

ALTER TABLE technicians ADD COLUMN listed boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN technicians.listed IS '挂牌（1205-10，8.3.91）：true 挂牌（默认，与升级前一样）；false 未挂牌——不能上牌、排班、派钟（服务端核对）';
