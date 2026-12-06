-- 1205-00 门票与餐票新规则（店主 2026-12-05「后台门票配置这里，餐饮的餐段与裸票餐费这两个页面要根据最新规则重新设计」，
-- 「套餐那一块跟旧有系统上的项目有差异，请以新版为准」）：票种上加四样，新规则本身由后台「门票」页的按钮经现有接口写入，不在迁移里改数据。
--   · meal_periods：含的那几餐限哪几个餐段（空 = 哪一段都算，即以前的做法）；例：含餐门票（晚餐另付）只含早餐、午餐、夜宵；
--   · meal_prices：票不含这一餐（或含的吃满了）时，这张票吃这一餐收多少（分，按餐段；没写的照餐饮规则里那一段的价、那一段不单独卖的不能吃）；
--     例：含餐门票（晚餐另付）晚餐 299、非餐门票晚餐 399；
--   · window_start / window_end：时段票（夜间票 21:00–次日 11:00）只能在这段时间里入场、开票、改成它；第一段到入场以后第一次到 window_end 为止，
--     之后照旧每 12 小时一段。一天里的第几分钟（门店时区），结束不晚于开始的跨过午夜；两个都空 = 不是时段票。
-- 只加列（都有默认值或可空，已有票种照旧）、加约束（先 NOT VALID，853 单独 VALIDATE）。回滚：先 docs/rollback/853_ticket_meal_rules_validate.down.sql，
-- 再 docs/rollback/852_ticket_meal_rules.down.sql。

ALTER TABLE ticket_types ADD COLUMN meal_periods text[] NOT NULL DEFAULT '{}';
ALTER TABLE ticket_types ADD COLUMN meal_prices jsonb NOT NULL DEFAULT '{}';
ALTER TABLE ticket_types ADD COLUMN window_start smallint;
ALTER TABLE ticket_types ADD COLUMN window_end smallint;

ALTER TABLE ticket_types ADD CONSTRAINT ticket_types_meal_periods_check
  CHECK (meal_periods <@ ARRAY['breakfast', 'lunch', 'dinner', 'supper']::text[]) NOT VALID;
ALTER TABLE ticket_types ADD CONSTRAINT ticket_types_meal_prices_check CHECK (jsonb_typeof(meal_prices) = 'object') NOT VALID;
ALTER TABLE ticket_types ADD CONSTRAINT ticket_types_window_check
  CHECK ((window_start IS NULL) = (window_end IS NULL)
         AND (window_start IS NULL OR (window_start BETWEEN 0 AND 1439 AND window_end BETWEEN 0 AND 1439 AND window_start <> window_end))) NOT VALID;

COMMENT ON COLUMN ticket_types.meal_periods IS '1205-00：含的那几餐限哪几个餐段（breakfast 早餐 / lunch 午餐 / dinner 晚餐 / supper 夜宵）；空 = 哪一段都算';
COMMENT ON COLUMN ticket_types.meal_prices IS '1205-00：票不含这一餐（或含的吃满了）时这张票吃这一餐的价，餐段 → 分（正整数）；没写的照餐饮规则里那一段的价，那一段不单独卖的不能吃';
COMMENT ON COLUMN ticket_types.window_start IS '1205-00 时段票（夜间票）：从一天里的第几分钟起能入场、开票（门店时区）；空 = 不是时段票';
COMMENT ON COLUMN ticket_types.window_end IS '1205-00 时段票：到一天里的第几分钟为止（不含，不晚于开始的跨过午夜）；门票第一段到入场以后第一次到这一刻为止，之后每 12 小时一段';
