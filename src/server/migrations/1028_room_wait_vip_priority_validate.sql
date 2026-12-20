-- yuzu:no-transaction
-- 接 1027_room_wait_vip_priority.sql：校验新增外键与 CHECK 约束，并并发创建 room_waits.target_category_id 外键索引。
-- 风险已知：只做 VALIDATE 与 CONCURRENTLY 建索引，不改数据；现有行满足约束。
-- 回滚：docs/rollback/1028_room_wait_vip_priority_validate.down.sql。

ALTER TABLE room_waits VALIDATE CONSTRAINT room_waits_target_category_id_fkey;
ALTER TABLE room_waits VALIDATE CONSTRAINT room_waits_priority_protected_by_fkey;
ALTER TABLE room_waits VALIDATE CONSTRAINT room_waits_priority_protected_check;
ALTER TABLE room_registrations VALIDATE CONSTRAINT room_registrations_priority_protected_by_fkey;
ALTER TABLE room_registrations VALIDATE CONSTRAINT room_registrations_priority_protected_check;
CREATE INDEX CONCURRENTLY IF NOT EXISTS room_waits_target_category_id_fk_idx ON room_waits (target_category_id) WHERE target_category_id IS NOT NULL;
