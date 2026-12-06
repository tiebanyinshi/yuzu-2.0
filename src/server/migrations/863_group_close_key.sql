-- 1206-02 团队预订「结束接待 / 取消」带操作编号（Codex #274 第 1 轮：团队预订页新加的「结束」直接发请求，没有操作编号）：
--   · 团队预订加「结束 / 取消的操作编号」close_key（可空）：带编号办成的记下编号，同一编号原样重提返回这张预订、不再办一次；
--   · 唯一索引兜底：一个编号只能用在一张预订上（表小，建索引一瞬间）。升级前结束 / 取消的为空，照旧。
-- 风险已知：只加一列（可空，不重写表）与一个部分唯一索引，不改已有数据；回滚见 docs/rollback/863_group_close_key.down.sql。

ALTER TABLE group_bookings ADD COLUMN close_key uuid;
COMMENT ON COLUMN group_bookings.close_key IS '结束接待 / 取消的操作编号（1206-02）：同一编号原样重提返回这张预订；一个编号只用在一张预订上。升级前办的、没带编号的为空';
CREATE UNIQUE INDEX group_bookings_close_key_uq ON group_bookings (close_key) WHERE close_key IS NOT NULL;
