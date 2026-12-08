-- 930 交班盲点默认开（收银台改版 CX72，店主 2026-12-07「shiftBlind 默认开，正式服也打开」，docs/CASHIER_REVAMP.md 第 6 节）。
-- 程序里的默认值（src/shared/frontdesk.ts）从关改成开；保存过前台规则的库里存着当时的默认 false，这里一起改成 true
-- （全公司的一份与各门店单独设的一份都改）。存的规则里没有这一项的（从没在后台保存过收银台规则），直接用新默认。
-- 改了以后：收银员交班先填实点、提交以后才看得到应有现金与长短款；有「查看历史营业日」的（值班经理以上）照旧直接看得到。
-- 正式服还没营业（CX00），不做过渡；要关的在「后台 → 手牌与前台 → 收银台」关。
-- 风险已知：改的是设置里前台规则的一项（不是账本、不是单据），其余各项原样保留。
-- 回滚：docs/rollback/930_shift_blind_default.down.sql。

UPDATE settings SET value = jsonb_set(value, '{shiftBlind}', 'true'::jsonb), updated_at = now()
WHERE key = 'frontdesk_rules' AND value -> 'shiftBlind' = 'false'::jsonb;

UPDATE store_settings SET value = jsonb_set(value, '{shiftBlind}', 'true'::jsonb), updated_at = now()
WHERE key = 'frontdesk_rules' AND value -> 'shiftBlind' = 'false'::jsonb;
