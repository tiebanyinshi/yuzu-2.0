-- yuzu:no-transaction
-- 1117_request_holds.sql 的外键与 CHECK 校验（新表是空的；purchase_requests、materials 的新列都是默认值；追加过的约束只放宽）。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写；各表只读一遍。
-- 回滚：docs/rollback/1118_request_holds_validate.down.sql。

ALTER TABLE request_holds VALIDATE CONSTRAINT request_holds_line_fkey;
ALTER TABLE request_holds VALIDATE CONSTRAINT request_holds_request_id_fkey;
ALTER TABLE request_holds VALIDATE CONSTRAINT request_holds_material_id_fkey;
ALTER TABLE request_holds VALIDATE CONSTRAINT request_holds_amount_check;
ALTER TABLE request_holds VALIDATE CONSTRAINT request_holds_paused_check;
ALTER TABLE request_holds VALIDATE CONSTRAINT request_holds_since_check;

ALTER TABLE request_hold_events VALIDATE CONSTRAINT request_hold_events_material_id_fkey;
ALTER TABLE request_hold_events VALIDATE CONSTRAINT request_hold_events_actor_id_fkey;
ALTER TABLE request_hold_events VALIDATE CONSTRAINT request_hold_events_kind_check;
ALTER TABLE request_hold_events VALIDATE CONSTRAINT request_hold_events_after_check;

ALTER TABLE purchase_requests VALIDATE CONSTRAINT purchase_requests_route_check;
ALTER TABLE purchase_requests VALIDATE CONSTRAINT purchase_requests_route_text_check;
ALTER TABLE materials VALIDATE CONSTRAINT materials_request_free_days_check;

ALTER TABLE approval_rules VALIDATE CONSTRAINT approval_rules_doc_type_check;
ALTER TABLE approval_requests VALIDATE CONSTRAINT approval_requests_doc_type_check;
ALTER TABLE approval_requests VALIDATE CONSTRAINT approval_requests_doc_kind_check;
ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_op_type_check;
ALTER TABLE op_fences VALIDATE CONSTRAINT op_fences_op_type_check;
