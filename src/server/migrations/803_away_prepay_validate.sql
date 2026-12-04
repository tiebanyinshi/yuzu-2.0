-- yuzu:no-transaction
-- 8.3.28 接 802：新外键与 CHECK 单独 VALIDATE，再建索引（不在事务里跑：802 那一批先提交、放掉换约束的强锁）。索引不用 CONCURRENTLY（同 801：
-- 升级用例整份执行迁移文件；都是部分索引、行很少，建索引时写入只等一瞬间）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/802_away_prepay.down.sql（一并删掉）。
ALTER TABLE tag_deposits VALIDATE CONSTRAINT tag_deposits_kind_chk;
ALTER TABLE tag_deposits VALIDATE CONSTRAINT tag_deposits_payer_note_chk;
ALTER TABLE visit_tag_locks VALIDATE CONSTRAINT visit_tag_locks_until_chk;
ALTER TABLE visit_incidents VALIDATE CONSTRAINT visit_incidents_away_lock_id_fkey;
ALTER TABLE visit_incidents VALIDATE CONSTRAINT visit_incidents_away_hours_chk;
ALTER TABLE visit_incidents VALIDATE CONSTRAINT visit_incidents_away_overdue_chk;
ALTER TABLE visit_incidents VALIDATE CONSTRAINT visit_incidents_kind_check;
CREATE INDEX IF NOT EXISTS visit_incidents_away_lock_idx ON visit_incidents (away_lock_id) WHERE away_lock_id IS NOT NULL;
-- 每一把锁每一级只记一条（几个进程同时扫也只记一次；ON CONFLICT 用它）
CREATE UNIQUE INDEX IF NOT EXISTS visit_incidents_away_overdue_uq ON visit_incidents (away_lock_id, away_hours) WHERE kind = 'away_overdue';
-- 「异常待办」里的外出逾期
CREATE INDEX IF NOT EXISTS visit_incidents_away_overdue_todo_idx ON visit_incidents (store_id, id) WHERE kind = 'away_overdue';
-- 每分钟扫不限时外出锁：还锁着的按锁牌时刻找
CREATE INDEX IF NOT EXISTS visit_tag_locks_unlimited_idx ON visit_tag_locks (locked_at) WHERE released_at IS NULL AND lock_until IS NULL;
