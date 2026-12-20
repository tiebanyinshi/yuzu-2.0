-- 康美房态加「占用」（店主 2026-12-18，设计见 docs/CRM_ROOM_FLOW.md 第 70 节、docs/PENDING_DECISIONS.md RF129–RF133）：
--   改房态多一样「占用」：空闲、已预订的房间才能占，必须写原因；占用的房间不参与自动派房、排队等房留房，
--   不能登记、安排项目、只开房、开单、换进来、派钟、计费，要用先「取消占用」。
--   ① space_room_states.blocked_at / blocked_reason / blocked_by：占用的时刻、原因、经办人（三列同时有值或同时为空）；
--      取消占用三列清空（房间历史里的 block、unblock 事件留底）。
--   ② 房间事件多两种：block 占用、unblock 取消占用（在当时的约束上追加，不照旧名单重建，与 890 同一个写法；
--      830 照固定名单重建过这条约束，本迁移排在它后面）。
-- 不加操作编号类型、不动「确认作废」约束：占用、取消占用与维修、恢复一样走 space_state。
-- 外键指向员工（schema-health 的例外，不另建索引）；新约束先 NOT VALID，VALIDATE 在 1021_room_block_validate.sql。
-- 风险已知：只加三列可空的列，现有行都为空，满足新约束；旧版本的代码不读这三列，回滚前后行为一样（占着的房间回滚以前先取消占用）。
-- 回滚：先 docs/rollback/1021_room_block_validate.down.sql，再 docs/rollback/1020_room_block.down.sql。

-- ───────────── ① 占用 ─────────────
ALTER TABLE space_room_states ADD COLUMN blocked_at timestamptz;
ALTER TABLE space_room_states ADD COLUMN blocked_reason text;
ALTER TABLE space_room_states ADD COLUMN blocked_by bigint;
ALTER TABLE space_room_states ADD CONSTRAINT space_room_states_blocked_by_fkey FOREIGN KEY (blocked_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE space_room_states ADD CONSTRAINT space_room_states_blocked_reason_check CHECK (char_length(btrim(blocked_reason)) BETWEEN 2 AND 100) NOT VALID;
ALTER TABLE space_room_states ADD CONSTRAINT space_room_states_blocked_check
  CHECK ((blocked_at IS NULL) = (blocked_reason IS NULL) AND (blocked_at IS NULL) = (blocked_by IS NULL)) NOT VALID;
COMMENT ON COLUMN space_room_states.blocked_at IS '占用的时刻（店主 2026-12-18）：有值的房间是「占用」，不参与自动派房，不能登记、开单、派钟、计费；取消占用清空';
COMMENT ON COLUMN space_room_states.blocked_reason IS '占用的原因（2–100 字，必填）；没占用为空';
COMMENT ON COLUMN space_room_states.blocked_by IS '谁设的占用（员工）；没占用为空';

-- ───────────── ② 房间事件多两种 ─────────────
DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
   WHERE conrelid = 'space_room_events'::regclass AND conname = 'space_room_events_kind_check';
  IF expression IS NULL THEN RAISE EXCEPTION '找不到 space_room_events 的事件种类约束'; END IF;
  ALTER TABLE space_room_events DROP CONSTRAINT space_room_events_kind_check;
  EXECUTE format('ALTER TABLE space_room_events ADD CONSTRAINT space_room_events_kind_check CHECK ((%s) OR kind IN (''block'', ''unblock'')) NOT VALID', expression);
END $$;
