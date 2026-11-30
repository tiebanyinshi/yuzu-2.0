-- 8.2.47 WCP 应用工作台第 4 批（店主 2026-11-30，docs/V8247_CANTEEN_RETIRE.md）：柚子饭堂网页（staff.yuzusystem.xyz）停用，
-- 员工端口只剩提示页与扫码打开小程序的校验文件。网页留下的几样凭证从此没人用，清掉（数据最小化），表与列都不动：
--   · 网页的登录会话（canteen_sessions 里不是员工小程序发的那些：员工小程序过渡期的「饭堂身份」会话还在用，等员工小程序线停用再说）；
--   · 饭点提醒的网页推送：这个实例的推送钥匙（私钥）删掉；员工手机的订阅停用，推送地址与两把钥匙换成占位（推送地址本身就是往那台手机发通知的凭证）；
--     发送记录、员工关掉的餐次照旧留着；
--   · 还没用掉的开通码（开通卡片上印的）清掉：网页的「我有开通码」没有了。
-- 不停用饭卡（canteen_employees.active 不动）：饭卡是员工小程序里吃饭的身份，按 staffmp_canteen_links 对着 WCP 账号。
-- 这几张表都没有只追加的保护。回滚：docs/rollback/784_canteen_web_retired.down.sql（删掉的凭证回不来，回滚只撤登记）。

-- 风险已知：只删网页的登录会话（令牌摘要），员工小程序发的（staffmp_canteen_sessions 里有的）不动；网页已经停用，这些会话没有接口再认
DELETE FROM canteen_sessions s WHERE NOT EXISTS (SELECT 1 FROM staffmp_canteen_sessions m WHERE m.token_hash = s.token_hash);

-- 风险已知：网页推送的钥匙只有一行（id = 1），只给饭点提醒用；8.2.47 起不再发网页推送
DELETE FROM web_push_keys WHERE id = 1;

-- 风险已知：订阅行留着（发送记录指着它），只把推送地址、两把钥匙换成占位并停用；推送地址唯一，占位按编号区分
UPDATE canteen_push_subscriptions
SET endpoint = 'retired:' || id, p256dh = '-', auth = '-', origin = NULL, last_error = NULL,
    disabled_at = coalesce(disabled_at, now()), disabled_reason = coalesce(disabled_reason, 'off'), updated_at = now()
WHERE endpoint NOT LIKE 'retired:%';

-- 风险已知：只清还没用掉的开通码（员工的饭卡、密码、对上的 WCP 账号都不动）
UPDATE canteen_employees SET activation_code = NULL, activation_expires_at = NULL, activation_key = NULL WHERE activation_code IS NOT NULL;
