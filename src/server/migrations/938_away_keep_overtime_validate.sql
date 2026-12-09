-- yuzu:no-transaction
-- 收银台改版 ⑤b 接 937：约束单独 VALIDATE，再给新表的外键建索引、给到点通知建一条部分索引（行很少；同 936 不用 CONCURRENTLY）。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/938_away_keep_overtime_validate.down.sql。
ALTER TABLE visit_tag_locks VALIDATE CONSTRAINT visit_tag_locks_keep_at_chk;
ALTER TABLE visit_tag_locks VALIDATE CONSTRAINT visit_tag_locks_due_notified_chk;
ALTER TABLE visit_incidents VALIDATE CONSTRAINT visit_incidents_overtime_hours_chk;
ALTER TABLE visit_overtime_dismissals VALIDATE CONSTRAINT visit_overtime_dismissals_store_id_fkey;
ALTER TABLE visit_overtime_dismissals VALIDATE CONSTRAINT visit_overtime_dismissals_visit_id_fkey;
ALTER TABLE visit_overtime_dismissals VALIDATE CONSTRAINT visit_overtime_dismissals_incident_id_fkey;
ALTER TABLE visit_overtime_dismissals VALIDATE CONSTRAINT visit_overtime_dismissals_created_by_fkey;
ALTER TABLE visit_overtime_dismissals VALIDATE CONSTRAINT visit_overtime_dismissals_hours_check;
ALTER TABLE visit_overtime_dismissals VALIDATE CONSTRAINT visit_overtime_dismissals_reason_check;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
-- visit_id 的外键由 937 的 (visit_id, hours) 唯一索引兜着
CREATE INDEX IF NOT EXISTS visit_overtime_dismissals_store_id_fk_idx ON visit_overtime_dismissals (store_id);
CREATE INDEX IF NOT EXISTS visit_overtime_dismissals_incident_id_fk_idx ON visit_overtime_dismissals (incident_id) WHERE incident_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS visit_overtime_dismissals_created_by_fk_idx ON visit_overtime_dismissals (created_by);
-- 日报按营业日列「取消超时提醒」
CREATE INDEX IF NOT EXISTS visit_overtime_dismissals_date_idx ON visit_overtime_dismissals (store_id, business_date);
-- 每分钟找到点还没通知的限时外出
CREATE INDEX IF NOT EXISTS visit_tag_locks_due_unnotified_idx ON visit_tag_locks (lock_until) WHERE released_at IS NULL AND due_notified_at IS NULL;
