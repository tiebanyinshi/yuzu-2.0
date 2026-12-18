-- 排队等房：排队记录与提醒员工通知客人（店主 2026-12-18「要加排队记录 事实观察排队情况 排队到了的话要及时通知客人」，
-- 通知方式定「不自动叫，只提醒员工去找」；设计 docs/ROOM_WAITS.md 第 8 节，docs/PENDING_DECISIONS.md PW1–PW8）。
--   room_wait_events：排队等房每一步一行——留房（hold）、放回排队（release）、员工已通知客人（informed）、进房（done）；
--   哪一位排队、哪间房、谁（系统做的为空）、几点。只追加。排队、取消、离店照旧读 room_waits 的几列，不另记。
-- 新表的外键、CHECK 随建表一起建（空表，照 916、1018 的先例），不另开 VALIDATE。
-- 风险已知：新建一张表，不改已有的行；升级前的排队照 room_waits 原来几列出记录（PW8），不补经过。
-- 回滚：docs/rollback/1025_room_wait_events.down.sql。

CREATE TABLE room_wait_events (
  id          bigserial PRIMARY KEY,
  store_id    bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  wait_id     bigint NOT NULL REFERENCES room_waits (id),
  kind        text NOT NULL CHECK (kind IN ('hold', 'release', 'informed', 'done')),
  space_id    bigint REFERENCES spaces (id),
  staff_id    bigint REFERENCES staff (id),
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'release' OR space_id IS NOT NULL),
  CHECK (kind <> 'informed' OR staff_id IS NOT NULL)
);
CREATE INDEX room_wait_events_wait_idx ON room_wait_events (wait_id, id);
CREATE INDEX room_wait_events_space_id_fk_idx ON room_wait_events (space_id) WHERE space_id IS NOT NULL;
CREATE INDEX room_wait_events_staff_id_fk_idx ON room_wait_events (staff_id) WHERE staff_id IS NOT NULL;
CREATE INDEX room_wait_events_store_idx ON room_wait_events (store_id, created_at);
CREATE TRIGGER room_wait_events_append_only BEFORE UPDATE OR DELETE ON room_wait_events FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE room_wait_events IS '排队等房的经过（店主 2026-12-18 PW1–PW8）：留房、放回排队、员工已通知客人、进房各一行；只追加；不存金额。排队、取消、离店读 room_waits';
COMMENT ON COLUMN room_wait_events.wait_id IS '哪一位客人的这一次排队（room_waits.id）';
COMMENT ON COLUMN room_wait_events.kind IS 'hold 房间空出来留给他（同时给员工发站内信）/ release 留的房不空了，放回排队 / informed 员工已当面告诉客人 / done 进了房（登记、换房、安排休息）';
COMMENT ON COLUMN room_wait_events.space_id IS '留的、放回的、进的哪间房（spaces.id）；已通知客人记当时留的那间';
COMMENT ON COLUMN room_wait_events.staff_id IS '谁（已通知客人、进房是经办人；留房、放回是每分钟的扫描或写操作以后顺手做的，为空）';
COMMENT ON COLUMN room_wait_events.detail IS '留房：排第几（position）、推给了几位员工（notified）、客人当时在哪（where）；放回：当时留的哪间（from）';
