-- 1191 前台发卡台手牌锁柜上下柜口径调整（店主 2026-12-30，CQ11 改定，docs/PENDING_DECISIONS.md）：
--   · 程序默认的前台规则 cabinetParity 从 none 改为 odd_upper（单号上柜、双号下柜，VIP 柜为通柜）；
--   · 存量库中全公司（settings）与各门店单独保存（store_settings）的前台规则若已存 cabinetParity 为 even_upper / none / null，
--     一并切为 odd_upper，其余规则字段原样保留；未存该键的直接沿用新默认；
--   · 男女宾 A、B、C、D 四个普通柜区（zone IN ('male', 'female')、kind = 'normal'、非离场占位牌、牌号为 A/B/C/D + 数字）
--     若原单张显式设过 upper / lower，清回 NULL 改按全局「单号上柜、双号下柜」规则推导；手工设成 full（通柜）的特例、VIP 柜与其他区普通柜均不动。
-- 风险已知：只更新前台规则提示选项与男女宾 A/B/C/D 四区普通柜原单张上下柜覆盖值，不触碰账本、单据、余额、权限与 VIP 柜 / 通柜特例；语句带精确 WHERE 且可幂等重跑。
-- 回滚：docs/rollback/1191_cabinet_parity_odd_upper.down.sql。

UPDATE settings
SET value = jsonb_set(value, '{cabinetParity}', '"odd_upper"'::jsonb), updated_at = now()
WHERE key = 'frontdesk_rules'
  AND value ? 'cabinetParity'
  AND (value ->> 'cabinetParity' IS NULL OR value ->> 'cabinetParity' IN ('even_upper', 'none'));

UPDATE store_settings
SET value = jsonb_set(value, '{cabinetParity}', '"odd_upper"'::jsonb), updated_at = now()
WHERE key = 'frontdesk_rules'
  AND value ? 'cabinetParity'
  AND (value ->> 'cabinetParity' IS NULL OR value ->> 'cabinetParity' IN ('even_upper', 'none'));

UPDATE hand_tags
SET cabinet_tier = NULL, updated_at = now()
WHERE zone IN ('male', 'female')
  AND kind = 'normal'
  AND placeholder_of IS NULL
  AND code ~ '^[ABCD][0-9]+$'
  AND cabinet_tier IN ('upper', 'lower');
