-- 8.3.54 一线几条按需求方（店主 2026-12-04「按需求方」，docs/PENDING_DECISIONS.md FL3–FL5，设计见 docs/ROOM_FL_V8354.md）：
--   · 房11（FL5）休息大厅床位显示休息客人：登记单多一种「休息」（rest）——客人在休息大厅的床位上休息、不带项目也占着床位；
--     就地加项目时把钟单补到这张登记单上（候排一样只能从空补一次）；离开床位（退房）或结账离店以后床位转待清；
--   · 房2（FL3）排队的钟 queued_clocks：同一位客人做完前一个接着做的项目——排进去那一刻挂账（一条还没派技师的明细），
--     前一个下钟时才派钟、才叫号（同一位技师接着做；按轮钟的交给钟房按当时的轮钟派）；派之前可以退（明细作废）或现在就派；
--   · 房5（FL4）改已做完的安排 session_amendments：房态「安排记录」里改技师、改项目、改钟数、改为不收费、恢复收费的修改记录（只追加）。
--     改的做法是作废原明细、另挂一笔、另建一张照原来时间的已下钟钟单（已生效的明细只追加），这张表记下改了什么、为什么、谁改的。
-- 新表的约束直接写；旧表（登记单、房间事件）放宽的三条约束先 NOT VALID，831（不在事务里）再 VALIDATE。
-- 操作编号都记成挂账一类（bill_post，与登记、候排、换项目一样），不加操作编号类型。
-- 风险已知：新建两张表；登记单两条、房间事件一条约束放宽成原来的超集（不改已有数据）。回滚：docs/rollback/830_room_flow_fl.down.sql（先执行 831 的）。

ALTER TABLE room_registrations DROP CONSTRAINT room_registrations_kind_check;
ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_kind_check CHECK (kind IN ('normal', 'bracket', 'backfill', 'rest')) NOT VALID;
ALTER TABLE room_registrations DROP CONSTRAINT room_registrations_session_or_pending;
ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_session_or_pending
  CHECK (session_id IS NOT NULL OR pending_item_id IS NOT NULL OR kind = 'rest') NOT VALID;
-- 房间历史多两种事件：queue 排队的钟（排进去、派出、交给钟房、取消）、amend 改已做完的安排
ALTER TABLE space_room_events DROP CONSTRAINT space_room_events_kind_check;
ALTER TABLE space_room_events ADD CONSTRAINT space_room_events_kind_check
  CHECK (kind IN ('register', 'move_out', 'move_in', 'checkout', 'extend', 'merge', 'unmerge', 'dirty', 'cleaned', 'maintenance', 'restore',
                  'revoke', 'backfill', 'room_fee', 'add_item', 'goods', 'wormhole_in', 'wormhole_out', 'assign', 'tag_check', 'queue', 'amend')) NOT VALID;
COMMENT ON COLUMN room_registrations.kind IS '登记单的种类：normal 普通 / bracket 括单 / backfill 补单 / rest 休息（8.3.54 FL5：休息大厅床位上休息的客人，不带项目也占床位）';

CREATE TABLE queued_clocks (
  id               bigserial PRIMARY KEY,
  store_id         bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  visit_id         bigint NOT NULL REFERENCES visits (id),
  line_id          bigint NOT NULL REFERENCES bill_lines (id),
  space_id         bigint REFERENCES spaces (id),
  after_session_id bigint REFERENCES technician_sessions (id),
  mode             text NOT NULL CHECK (mode IN ('same', 'rotation')),
  technician_id    bigint REFERENCES technicians (id),
  call_type        text NOT NULL CHECK (call_type IN ('rotation', 'designated', 'call')),
  status           text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'dispatched', 'released', 'cancelled')),
  session_id       bigint REFERENCES technician_sessions (id),
  hold_reason      text CHECK (char_length(hold_reason) <= 200),
  created_by       bigint NOT NULL REFERENCES staff (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  ended_at         timestamptz,
  ended_by         bigint REFERENCES staff (id),
  CHECK ((status = 'dispatched') = (session_id IS NOT NULL)),
  CHECK ((status = 'queued') = (ended_at IS NULL)),
  CHECK (mode = 'rotation' OR technician_id IS NOT NULL)
);
COMMENT ON TABLE queued_clocks IS '排队的钟（8.3.54 FL3，房2）：做完前一个接着做的项目。排进去时已挂账（line_id，一条还没派技师的明细），前一个下钟时派钟（session_id）；不存金额';
COMMENT ON COLUMN queued_clocks.visit_id IS '哪位客人（来访）';
COMMENT ON COLUMN queued_clocks.line_id IS '排进去时挂的明细（项目、档次、钟数、金额都看它；作废了这一条排队也就取消了）';
COMMENT ON COLUMN queued_clocks.space_id IS '排进去时客人所在的房间（只给看；派钟时按客人当时登记的房间）';
COMMENT ON COLUMN queued_clocks.after_session_id IS '排在哪一张钟单后面（同一位技师接着做时，派给这张钟单最后转到的那位技师；派钟的时机是这位客人手上没有还没结束的钟、前面也没有排着的）';
COMMENT ON COLUMN queued_clocks.mode IS 'same 同一位技师接着做（前一个钟的技师）/ rotation 到时候按当时的轮钟派';
COMMENT ON COLUMN queued_clocks.technician_id IS '同一位技师接着做时，排进去那一刻是哪位（前一个钟换了技师的，派给最后做完的那位）';
COMMENT ON COLUMN queued_clocks.call_type IS '派钟时的上钟方式';
COMMENT ON COLUMN queued_clocks.status IS 'queued 排着 / dispatched 已派（session_id）/ released 不再排着（按轮钟的交给钟房派钟；或客人已离店，明细照账单）/ cancelled 取消了（明细作废）';
COMMENT ON COLUMN queued_clocks.session_id IS '派出去的钟单';
COMMENT ON COLUMN queued_clocks.hold_reason IS '到点了没派成的原因（技师不在、没有空闲的轮钟技师……），下次再试';
COMMENT ON COLUMN queued_clocks.ended_at IS '派出去或取消的时刻';
CREATE UNIQUE INDEX queued_clocks_line_id_uq ON queued_clocks (line_id);
CREATE INDEX queued_clocks_visit_id_fk_idx ON queued_clocks (visit_id);
CREATE INDEX queued_clocks_open_idx ON queued_clocks (store_id, id) WHERE status = 'queued';
CREATE INDEX queued_clocks_space_id_fk_idx ON queued_clocks (space_id) WHERE space_id IS NOT NULL;
CREATE INDEX queued_clocks_after_session_id_fk_idx ON queued_clocks (after_session_id) WHERE after_session_id IS NOT NULL;
CREATE INDEX queued_clocks_technician_id_fk_idx ON queued_clocks (technician_id) WHERE technician_id IS NOT NULL;
CREATE UNIQUE INDEX queued_clocks_session_id_uq ON queued_clocks (session_id) WHERE session_id IS NOT NULL;

CREATE TABLE session_amendments (
  id             bigserial PRIMARY KEY,
  store_id       bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  visit_id       bigint NOT NULL REFERENCES visits (id),
  session_id     bigint NOT NULL REFERENCES technician_sessions (id),
  new_session_id bigint REFERENCES technician_sessions (id),
  kind           text NOT NULL CHECK (kind IN ('technician', 'item', 'clocks', 'free', 'restore')),
  amount_before  integer NOT NULL CHECK (amount_before >= 0),
  amount_after   integer NOT NULL CHECK (amount_after >= 0),
  detail         jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason         text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 2 AND 100),
  op_key         uuid NOT NULL UNIQUE,
  created_by     bigint NOT NULL REFERENCES staff (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind IN ('free', 'restore')) = (new_session_id IS NULL))
);
COMMENT ON TABLE session_amendments IS '改已做完的安排（8.3.54 FL4，房5）：只追加。改技师、项目、钟数：原钟单的明细作废、另挂一笔、另建一张照原来时间的已下钟钟单（new_session_id）；改为不收费只作废明细；恢复收费照作废前的明细再挂一笔、记回原钟单。金额单位分';
COMMENT ON COLUMN session_amendments.session_id IS '改的是哪一张已下钟的钟单';
COMMENT ON COLUMN session_amendments.new_session_id IS '改完的那一张（改技师、改项目、改钟数另建的已下钟钟单）；改为不收费、恢复收费为空（记在原钟单上）';
COMMENT ON COLUMN session_amendments.kind IS 'technician 改技师 / item 改项目 / clocks 改钟数 / free 改为不收费 / restore 恢复收费';
COMMENT ON COLUMN session_amendments.amount_before IS '改之前这张钟单在手牌上的金额；单位：分';
COMMENT ON COLUMN session_amendments.amount_after IS '改之后的金额（改为不收费为 0）；单位：分';
COMMENT ON COLUMN session_amendments.detail IS '改之前、改之后的技师、项目、钟数（当时的快照）';
COMMENT ON COLUMN session_amendments.op_key IS '操作编号（挂账一类 bill_post）';
CREATE INDEX session_amendments_visit_id_fk_idx ON session_amendments (visit_id);
CREATE INDEX session_amendments_session_id_fk_idx ON session_amendments (session_id);
CREATE INDEX session_amendments_new_session_id_fk_idx ON session_amendments (new_session_id) WHERE new_session_id IS NOT NULL;
