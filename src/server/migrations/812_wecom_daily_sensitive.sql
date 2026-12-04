-- 8.3.33 每日敏感操作汇总推企业微信（店主 2026-12-03《发卡台与收银台优化 PRD》I16「敏感操作日报」；docs/CASHIER_V8326.md 第 19 节）：
--   · 企业微信推送记录 wecom_pushes 加一种 daily_sensitive：营业日切换以后，把上一个营业日的门票降档、门票打折、单项打折、优惠 / 免单、
--     反结账、作废明细、解开锁单、退款单等推到同一个群机器人（ERP_WECOM_WEBHOOK）；开关在后台「可调的数值」（默认开，键值设置，不加列）；
--   · 同一个营业日只推一次：period_key（那个营业日）的部分唯一索引兜底，与每周一推同一套认领、租约、重试；
--   · 种类与 period_key 的两条约束换成含新种类的（先 NOT VALID，813 不在事务里再 VALIDATE）。
-- 风险已知：只放宽两条约束、加一个部分唯一索引（表很小），不改旧数据。回滚：docs/rollback/812_wecom_daily_sensitive.down.sql（先执行 813 的）。

ALTER TABLE wecom_pushes DROP CONSTRAINT wecom_pushes_kind_check;
ALTER TABLE wecom_pushes ADD CONSTRAINT wecom_pushes_kind_check CHECK (kind IN ('weekly', 'test', 'daily_sensitive')) NOT VALID;
ALTER TABLE wecom_pushes DROP CONSTRAINT wecom_pushes_check;
ALTER TABLE wecom_pushes ADD CONSTRAINT wecom_pushes_period_check CHECK ((kind IN ('weekly', 'daily_sensitive')) = (period_key IS NOT NULL)) NOT VALID;
CREATE UNIQUE INDEX wecom_pushes_daily_sensitive_once ON wecom_pushes (period_key) WHERE kind = 'daily_sensitive';
COMMENT ON COLUMN wecom_pushes.kind IS 'weekly 每周一推 / test 发一条试试 / daily_sensitive 每日敏感操作汇总（8.3.33）';
COMMENT ON COLUMN wecom_pushes.period_key IS 'weekly：那一周的周一（门店时区）；daily_sensitive：汇总的那个营业日；test 为空';
