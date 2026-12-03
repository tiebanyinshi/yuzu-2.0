-- yuzu:no-transaction
-- 8.3.27 接 800：结账锁单的外键、CHECK 与操作编号的类型约束单独 VALIDATE，再建外键与「在店锁着的」两个部分索引
-- （不在事务里跑：800 那一批先提交、放掉换约束的强锁；校验只拿 SHARE UPDATE EXCLUSIVE）。索引不用 CONCURRENTLY：升级用例整份执行迁移文件，
-- 一份里有多句的 CONCURRENTLY 会失败；都是部分索引、行很少，建索引时写入只等一瞬间（同 480 的说明）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/800_bill_lock.down.sql（一并删掉）。
ALTER TABLE visits VALIDATE CONSTRAINT visits_bill_locked_by_fkey;
ALTER TABLE visits VALIDATE CONSTRAINT visits_bill_lock_pair_chk;
ALTER TABLE visits VALIDATE CONSTRAINT visits_bill_lock_reason_chk;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
CREATE INDEX IF NOT EXISTS visits_bill_locked_by_idx ON visits (bill_locked_by) WHERE bill_locked_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS visits_bill_locked_open_idx ON visits (store_id) WHERE status = 'open' AND bill_locked_at IS NOT NULL;
-- 收银台「操作记录」按来访读锁单、解锁的审计（每张手牌一条）
CREATE INDEX IF NOT EXISTS audit_logs_bill_lock_idx ON audit_logs (target_id) WHERE action IN ('frontdesk_bill_locked', 'frontdesk_bill_unlocked');
