-- 团队套餐每人优惠价与预订总价确认单 第一期（店主 2026-12-11，docs/GROUP_DEAL_PRICE.md；PENDING_DECISIONS「团队套餐优惠价与成交价」TD1 起）：
--   · group_packages.deal_price_cents：套餐的每人优惠价（分）。空 = 没设优惠价，按清单合计（门市价）；只有清单套餐（1206-10，lines 不空）能设，
--     不能高于清单合计（服务端按存的时候的价目表核对）。
--   · group_bookings.deal_price_cents：这张预订的每人成交价（分）。建预订时照套餐抄（没设优惠价的抄清单合计），之后改套餐、改价目表不影响；
--     有「团队预订」权限的管家能改（不用授权，改了记操作记录），不能高于这张预订记下的清单合计；没选套餐或旧版套餐的为空。
--   · group_bookings.min_count：保底人数。空 = 不设（按实到人数）；设了的 1 ≤ 保底 ≤ 预计人数（只有清单套餐的预订能设）。
--     发卡台调人数不能调到保底以下（服务端拦，这条 CHECK 兜底）。
--   · group_bookings.extras：附加优惠（包房、PS5 之类），一行一句话（jsonb 字符串数组，最多 10 行、每行 1–40 字由服务端核对），
--     只记下来写进确认单，结账由收银员照确认单手动处理。
-- 这一期只记下来、给确认单与团队卡片用，结账照旧按账单算（第二期才按成交价收）。
-- CHECK 先 NOT VALID，875 再校验（都是刚加的列，校验不会失败）。只加列与约束，不改数据，不加操作编号类型。
-- 风险已知：group_packages、group_bookings 行数少；extras 的常量默认值不重写表。
-- 回滚：先 docs/rollback/875_group_deal_price_validate.down.sql，再 docs/rollback/874_group_deal_price.down.sql。

ALTER TABLE group_packages ADD COLUMN IF NOT EXISTS deal_price_cents bigint;
COMMENT ON COLUMN group_packages.deal_price_cents IS '每人优惠价（店主 2026-12-11）；单位：分。空 = 没设优惠价，按清单合计（门市价）；只有清单套餐能设，不高于清单合计';

ALTER TABLE group_bookings ADD COLUMN IF NOT EXISTS deal_price_cents bigint;
ALTER TABLE group_bookings ADD COLUMN IF NOT EXISTS min_count integer;
ALTER TABLE group_bookings ADD COLUMN IF NOT EXISTS extras jsonb NOT NULL DEFAULT '[]'::jsonb;
COMMENT ON COLUMN group_bookings.deal_price_cents IS '每人成交价（店主 2026-12-11）；单位：分。建预订时照套餐优惠价抄（没设的抄清单合计），管家能改；没选清单套餐的为空';
COMMENT ON COLUMN group_bookings.min_count IS '保底人数（店主 2026-12-11）：实到少于它按它算；空 = 不设，按实到人数';
COMMENT ON COLUMN group_bookings.extras IS '附加优惠（店主 2026-12-11，包房、PS5 之类）：一行一句话的字符串数组，写进确认单，结账由收银员照确认单手动处理';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'group_packages'::regclass AND conname = 'group_packages_deal_price_check') THEN
    ALTER TABLE group_packages ADD CONSTRAINT group_packages_deal_price_check
      CHECK (deal_price_cents IS NULL OR deal_price_cents BETWEEN 0 AND 100000000) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'group_bookings'::regclass AND conname = 'group_bookings_deal_price_check') THEN
    ALTER TABLE group_bookings ADD CONSTRAINT group_bookings_deal_price_check
      CHECK (deal_price_cents IS NULL OR deal_price_cents BETWEEN 0 AND 100000000) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'group_bookings'::regclass AND conname = 'group_bookings_min_count_check') THEN
    ALTER TABLE group_bookings ADD CONSTRAINT group_bookings_min_count_check
      CHECK (min_count IS NULL OR (min_count >= 1 AND min_count <= expected_count)) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'group_bookings'::regclass AND conname = 'group_bookings_extras_check') THEN
    ALTER TABLE group_bookings ADD CONSTRAINT group_bookings_extras_check
      CHECK (jsonb_typeof(extras) = 'array' AND jsonb_array_length(extras) <= 10) NOT VALID;
  END IF;
END $$;
