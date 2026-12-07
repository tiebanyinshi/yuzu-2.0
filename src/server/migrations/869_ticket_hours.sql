-- 门票 12 / 24 小时拆成两种票种（店主 2026-12-07「价目与套餐 - 门票配置，12 小时和 24 小时拆成 2 种票种单独配置；买单自动推荐票种机制同比调整」，
-- docs/TICKET_PICK.md 第 12 节）：
--   · ticket_types.hours：时长 12 / 24 小时；空 = 升级前的两档票种与时段票，照旧按 12 小时档、24 小时档两个价。
--   · 12 / 24 小时票只填一个价、一个含几餐，照 @shared/checkout 的 ticketTiers 存进原来的两档列（接待留存的票价、团队套餐、券、
--     看板、小程序都还读这两列）：24 小时票两档一样；12 小时票的 24 小时档 = 两张 12 小时（超过 12 小时又没有 24 小时的票可换时才按它收），
--     含几餐也是两张的（最多 9）。ticket_types_hours_check 把这条写死，另外时段票不分 12 / 24 小时。
--   · 不自动拆已有的票种：店主在「门票」里改一种、选它的时长，另一种时长新增一个票种；没改的照旧是两档。
-- 先 NOT VALID，870 再校验（这一列刚加、都是空，校验不会失败）。只加列与约束，不改数据，不加操作编号类型。
-- 风险已知：ticket_types 只有几行。回滚：先 docs/rollback/870_ticket_hours_validate.down.sql，再 docs/rollback/869_ticket_hours.down.sql。
ALTER TABLE ticket_types ADD COLUMN IF NOT EXISTS hours smallint;
COMMENT ON COLUMN ticket_types.hours IS '店主 2026-12-07：时长 12 / 24 小时（只一个价、一个含几餐，照 ticketTiers 存进两档列：24 小时票两档一样，12 小时票的 24 小时档是两张的价与餐数）；空 = 升级前的两档票种或时段票';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'ticket_types'::regclass AND conname = 'ticket_types_hours_check') THEN
    ALTER TABLE ticket_types ADD CONSTRAINT ticket_types_hours_check CHECK (
      hours IS NULL
      OR (window_start IS NULL AND window_end IS NULL AND (
            (hours = 12 AND price_24h = price_12h * 2 AND meals_24h = least(9, meals_12h * 2))
         OR (hours = 24 AND price_12h = price_24h AND meals_12h = meals_24h)))
    ) NOT VALID;
  END IF;
END $$;
