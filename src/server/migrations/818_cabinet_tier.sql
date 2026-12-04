-- 8.3.36 柜况并入发卡台（店主 2026-12-03《发卡台与收银台优化 PRD》I10；docs/CASHIER_V8326.md 第 25 节）：
--   · 手牌加 cabinet_tier：这张牌对应的柜子是上柜还是下柜（后台「手牌池」逐张设，空 = 没设，按前台规则的单双号提示或不提示）；
--     只做提示，发牌不按它自动分（PRD 的 hint_only）。
-- 空闲多久不另存（PRD 原想在 hand_tags 记 last_released_at）：结账、取消来访、换牌都是先锁来访，再去改手牌会和发牌
-- 「手牌 → 来访」的加锁方向反过来；改成手牌板按来访的离场时间与换牌记录现算，索引在 819 建。
-- 约束先 NOT VALID，819 再 VALIDATE。
ALTER TABLE hand_tags ADD COLUMN IF NOT EXISTS cabinet_tier text;
ALTER TABLE hand_tags ADD CONSTRAINT hand_tags_cabinet_tier_check CHECK (cabinet_tier IS NULL OR cabinet_tier IN ('upper', 'lower')) NOT VALID;
COMMENT ON COLUMN hand_tags.cabinet_tier IS '上柜还是下柜（8.3.36 I10）：upper 上柜 / lower 下柜；空 = 没设（发卡台按前台规则的单双号提示，或不提示）。只做提示，发牌不按它自动分';
