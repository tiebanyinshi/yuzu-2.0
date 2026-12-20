-- 房间价格表第 5 批 5e-3a（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 4.3 节、第 8 节第 5 条，PENDING_DECISIONS FJ10）：
-- 轰趴房的价只在价格表：门店打开「新房费计价」以后开的轰趴房使用单，开单那一刻记下价格表那一行的收法快照（price）与开单选的档（price_tier_hours），
-- 结束时照这份快照算（开房选一档，超了自动升档，只升不降），不再从价目表「轰趴房」那几档取。打开以前开的照旧收完。
-- 风险已知：只加两列可空列，已有的使用单一行不改；不加约束、操作编号类型、岗位。
-- 回滚：docs/rollback/1008_party_usage_price.down.sql（有带快照的使用单时中止）。
ALTER TABLE space_usages ADD COLUMN IF NOT EXISTS price jsonb;
ALTER TABLE space_usages ADD COLUMN IF NOT EXISTS price_tier_hours smallint;
COMMENT ON COLUMN space_usages.price IS '开单那一刻价格表那一行的收法快照（{plan, department, categoryId}，金额单位分）：「新房费计价」打开以后开的轰趴房才有，结束时照它算；没有的照价目表或业态计费（5e-3a）';
COMMENT ON COLUMN space_usages.price_tier_hours IS '开单选的套餐档（小时）：带 price 的才有；超了自动升档，只升不降（FJ10）';
