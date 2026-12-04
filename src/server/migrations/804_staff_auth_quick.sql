-- 8.3.29 当场授权的两种快捷方式（店主 2026-12-03《发卡台与收银台优化 PRD》I17，D4；docs/CASHIER_V8326.md 第 11 节）：
-- ① 授权人刷自己的权限卡：员工加「权限卡芯片号」，一张卡只绑一个人，不能同时是手牌或技师工牌（绑卡时拿芯片号绑定锁核对）；
-- ② 点选授权人、输他的 6 位授权密码：员工加「授权密码摘要」与生成时间，系统生成、只显示一次（照点单密码，121），库里只存 scrypt 摘要。
-- 原来的「授权人手机号 + 登录密码」照旧能用（收在「其他方式」里）。
-- 新 CHECK 先 NOT VALID，805（不在事务里）再 VALIDATE 并建唯一索引（AGENTS 库结构规范）。
-- 风险已知：只加可空列、默认 0 的版本号与约束，不改旧数据；员工表没有保护触发器要跟着改。
-- 回滚：docs/rollback/805_staff_auth_quick_validate.down.sql，再 docs/rollback/804_staff_auth_quick.down.sql。

ALTER TABLE staff
  ADD COLUMN auth_card_uid text,
  ADD COLUMN auth_pin_hash text,
  ADD COLUMN auth_pin_updated_at timestamptz,
  ADD COLUMN auth_quick_version integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN staff.auth_card_uid IS '当场授权的权限卡芯片号（8.3.29 I17）：写法同 hand_tags.card_uid（大写字母与数字 4–32 位）；空 = 没绑。全库唯一，不能同时是手牌或技师工牌';
COMMENT ON COLUMN staff.auth_pin_hash IS '当场授权的 6 位授权密码（8.3.29 I17）：整个密码的 scrypt 摘要（与登录密码同一套），系统生成、只显示一次；空 = 没有。点选授权人后输它，输错与登录共用限次';
COMMENT ON COLUMN staff.auth_pin_updated_at IS '授权密码什么时候生成的；与 auth_pin_hash 同时有、同时空';
COMMENT ON COLUMN staff.auth_quick_version IS '授权密码、权限卡的版本号：每次生成、收回、绑、解绑与「作废还没回音的那一次」都加 1；请求带上读到的版本号，对不上就拒绝（晚到的旧请求不会覆盖后来的改动）';

ALTER TABLE staff ADD CONSTRAINT staff_auth_card_uid_chk CHECK (auth_card_uid IS NULL OR auth_card_uid ~ '^[0-9A-Z]{4,32}$') NOT VALID;
ALTER TABLE staff ADD CONSTRAINT staff_auth_pin_pair_chk CHECK ((auth_pin_hash IS NULL) = (auth_pin_updated_at IS NULL)) NOT VALID;
