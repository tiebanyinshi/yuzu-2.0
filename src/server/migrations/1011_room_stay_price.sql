-- 房间价格表第 5 批 5e-3c（店主 2026-12-16 JG7、FJ44，docs/ROOM_PRICE_TABLE.md 第 4.4 节、第 8 节第 7 条）：客房的价只在价格表。
-- 门店打开「新房费计价」以后入住、价格表那一行按客房收的入住单，入住时选钟点或过夜，记下那一刻的收法快照（price：{plan, department, categoryId, stay}）。
-- 过夜照原来的全天房（rate = 过夜价，FJ44 的 12:00 / 18:00 不变）；钟点照快照算（钟点价 / 几小时，超时宽限后每小时，加到过夜价改按过夜）。
-- 客房不打会员价（JG7）：带快照的入住单 rate 就是价格表的价，不取 room_type_member_prices。打开以前入住的照旧收完。
-- 风险已知：只加一列可空列，已有的入住单一行不改；不加约束、操作编号类型、岗位。回滚：docs/rollback/1011_room_stay_price.down.sql。
ALTER TABLE room_stays ADD COLUMN IF NOT EXISTS price jsonb;
COMMENT ON COLUMN room_stays.price IS '入住那一刻价格表那一行的收法快照（{plan, department, categoryId, stay: clock|night}，金额单位分）：「新房费计价」打开以后入住的客房才有，钟点照它算；没有的照客房房型的价与会员价（5e-3c）';
