-- yuzu:no-transaction
-- 8.3.29 接 804：新 CHECK 单独 VALIDATE，再建权限卡芯片号的唯一索引（不在事务里跑：804 那一批先提交、放掉加约束的强锁）。
-- 索引不用 CONCURRENTLY（同 801：升级用例整份执行迁移文件；员工表行很少）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/805_staff_auth_quick_validate.down.sql。
ALTER TABLE staff VALIDATE CONSTRAINT staff_auth_card_uid_chk;
ALTER TABLE staff VALIDATE CONSTRAINT staff_auth_pin_pair_chk;
-- 一张权限卡只绑一个人（全库，不分门店：员工可以在几家门店上班）
CREATE UNIQUE INDEX IF NOT EXISTS staff_auth_card_uid_uq ON staff (auth_card_uid) WHERE auth_card_uid IS NOT NULL;
