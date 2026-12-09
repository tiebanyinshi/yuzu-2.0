-- yuzu:no-transaction
-- 收银台改版 ⑦ 接 941：外键、CHECK 与「操作编号」「确认作废」的类型约束单独 VALIDATE，再建外键索引（代付、挂会员的人只在少数来访上有值，部分索引；同 936 不用 CONCURRENTLY）。
-- 已做过的再跑一遍什么也不做。风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/942_cashier_member_validate.down.sql。
ALTER TABLE members VALIDATE CONSTRAINT members_pay_pin_pair_chk;
ALTER TABLE member_pin_failures VALIDATE CONSTRAINT member_pin_failures_member_id_fkey;
ALTER TABLE member_pin_events VALIDATE CONSTRAINT member_pin_events_member_id_fkey;
ALTER TABLE member_pin_events VALIDATE CONSTRAINT member_pin_events_staff_id_fkey;
ALTER TABLE member_pin_events VALIDATE CONSTRAINT member_pin_events_store_id_fkey;
ALTER TABLE visits VALIDATE CONSTRAINT visits_member_attached_by_fkey;
ALTER TABLE visits VALIDATE CONSTRAINT visits_member_attach_chk;
ALTER TABLE visits VALIDATE CONSTRAINT visits_pay_by_visit_id_fkey;
ALTER TABLE visits VALIDATE CONSTRAINT visits_pay_by_self_chk;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
CREATE INDEX IF NOT EXISTS member_pin_events_member_idx ON member_pin_events (member_id, id DESC);
CREATE INDEX IF NOT EXISTS member_pin_events_staff_idx ON member_pin_events (staff_id);
CREATE INDEX IF NOT EXISTS member_pin_events_store_date_idx ON member_pin_events (store_id, business_date);
CREATE INDEX IF NOT EXISTS visits_member_attached_by_idx ON visits (member_attached_by) WHERE member_attached_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS visits_pay_by_visit_idx ON visits (pay_by_visit_id) WHERE pay_by_visit_id IS NOT NULL;
