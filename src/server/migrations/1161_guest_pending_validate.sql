-- yuzu:no-transaction
-- 接 1160_guest_pending.sql：约束单独 VALIDATE，再给新表建索引（新表还没有行，不用 CONCURRENTLY）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束、建索引，不改数据；VALIDATE 不挡线上读写。
-- 回滚：docs/rollback/1161_guest_pending_validate.down.sql。
ALTER TABLE visit_handlings VALIDATE CONSTRAINT visit_handlings_store_id_fkey;
ALTER TABLE visit_handlings VALIDATE CONSTRAINT visit_handlings_visit_id_fkey;
ALTER TABLE visit_handlings VALIDATE CONSTRAINT visit_handlings_created_by_fkey;
ALTER TABLE visit_handlings VALIDATE CONSTRAINT visit_handlings_reasons_check;
ALTER TABLE visit_handlings VALIDATE CONSTRAINT visit_handlings_note_check;
ALTER TABLE visit_handlings VALIDATE CONSTRAINT visit_handlings_hours_check;
ALTER TABLE visit_handlings VALIDATE CONSTRAINT visit_handlings_key_check;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
-- 手牌板、账单按来访取最近一次处理时的挂账
CREATE INDEX IF NOT EXISTS visit_handlings_visit_idx ON visit_handlings (visit_id, id);
-- 「已处理」页签、日报按营业日取（store_id 的外键也由它兜着）
CREATE INDEX IF NOT EXISTS visit_handlings_date_idx ON visit_handlings (store_id, business_date);
CREATE INDEX IF NOT EXISTS visit_handlings_created_by_fk_idx ON visit_handlings (created_by);
