-- yuzu:no-transaction
-- 1020_room_block.sql 的外键与 CHECK 校验（新加的三列现有行都为空；房间事件的种类只多不少，校验不会失败）。
-- 风险已知：只做 VALIDATE，不改数据；现有行满足约束，不会失败。
-- 回滚：docs/rollback/1021_room_block_validate.down.sql。

ALTER TABLE space_room_states VALIDATE CONSTRAINT space_room_states_blocked_by_fkey;
ALTER TABLE space_room_states VALIDATE CONSTRAINT space_room_states_blocked_reason_check;
ALTER TABLE space_room_states VALIDATE CONSTRAINT space_room_states_blocked_check;
ALTER TABLE space_room_events VALIDATE CONSTRAINT space_room_events_kind_check;
