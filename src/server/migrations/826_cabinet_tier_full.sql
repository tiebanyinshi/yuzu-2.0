-- 柜子类型扩展为三种：上柜 / 下柜 / 通柜（店主 2026-12-04：尾数单号下柜、双数上柜、VIP 柜通柜；docs/CASHIER_V8326.md 第 25 节）：
--   · hand_tags.cabinet_tier 约束追加 'full'（通柜），原有 'upper'（上柜）/ 'lower'（下柜）/ NULL（未单独指定，按规则推导）不变；
--   · 只放宽约束与更新注释，不改已有数据；约束先 NOT VALID，827 再 VALIDATE。
ALTER TABLE hand_tags DROP CONSTRAINT IF EXISTS hand_tags_cabinet_tier_check;
ALTER TABLE hand_tags ADD CONSTRAINT hand_tags_cabinet_tier_check CHECK (cabinet_tier IS NULL OR cabinet_tier IN ('upper', 'lower', 'full')) NOT VALID;
COMMENT ON COLUMN hand_tags.cabinet_tier IS '柜子类型（8.3.36 I10，店主 2026-12-04 扩为三种）：upper 上柜 / lower 下柜 / full 通柜；空 = 未单独指定（发卡台与手牌池按前台规则提示：VIP 柜默认为通柜，普通柜按牌号末位单双号提示，或不提示）。只做提示，发牌不按它自动分';
