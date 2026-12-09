-- 包房技师终端第 1 批（店主 2026-12-09，设计见 docs/ROOM_TERMINAL.md）：每间技师房放一台平板，技师到房核对上钟、加钟、暂停计时、
-- 呼叫服务、看只读账单；换技师 / 换项目 / 换房 / 退钟 / 加项目提交给钟房确认（RT1）。
--   ① 岗位「包房终端」（room_terminal）：设备账号，只能打开包房终端（在当时的岗位约束上追加，不照旧名单重建，写法见 164）；
--   ② room_terminals：设备账号绑一间房（同一时刻一个账号一间、一间一个账号；解绑只改 active，历史留着）；
--   ③ 钟单的暂停计时：technician_sessions 加正在暂停的起点 paused_at 与已结束的暂停累计秒数 paused_seconds（RT2：暂停的时间不计入
--      技师按分钟的提成，也不算进计划下钟时刻）；每一次暂停记一行 technician_session_pauses（只追加：恢复时补上恢复时刻）；
--   ④ room_terminal_requests：终端提交给钟房的申请（钟房处理或驳回，只改状态）；
--   ⑤ room_service_calls：终端发起的呼叫（前台 / 水吧 / 保洁 / 服务台；接单、完成只改状态）。
-- 写入都带操作编号（各表自己的 client_key 唯一，原样重提拿回原来那一行），不进 idempotency_keys / op_fences 的类型约束；
-- 加钟照旧走房态中心续钟（操作编号类型 bill_post）。
-- 外键、CHECK 先 NOT VALID，991 再 VALIDATE；外键各建索引。
-- 风险已知：只加表、加可空列与带常量默认值的列（不重写表），岗位约束只追加一个值；不改现有数据。
-- 回滚：先 docs/rollback/991_room_terminal_validate.down.sql，再 docs/rollback/990_room_terminal.down.sql。

-- ───────────── ① 岗位「包房终端」 ─────────────
DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'staff'::regclass AND conname = 'staff_role_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原岗位约束不存在'; END IF;
  ALTER TABLE staff DROP CONSTRAINT staff_role_check;
  EXECUTE format('ALTER TABLE staff ADD CONSTRAINT staff_role_check CHECK ((%s) OR role = ''room_terminal'')', expression);
END $$;

-- ───────────── ② 终端绑定 ─────────────
CREATE TABLE room_terminals (
  id            bigserial PRIMARY KEY,
  store_id      bigint NOT NULL DEFAULT yuzu_store(),
  staff_id      bigint NOT NULL,
  space_id      bigint NOT NULL,
  note          text NOT NULL DEFAULT '',
  active        boolean NOT NULL DEFAULT true,
  last_seen_at  timestamptz,
  created_by    bigint NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  ended_by      bigint,
  ended_at      timestamptz
);
ALTER TABLE room_terminals ADD CONSTRAINT room_terminals_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE room_terminals ADD CONSTRAINT room_terminals_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_terminals ADD CONSTRAINT room_terminals_space_id_fkey FOREIGN KEY (space_id) REFERENCES spaces (id) NOT VALID;
ALTER TABLE room_terminals ADD CONSTRAINT room_terminals_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_terminals ADD CONSTRAINT room_terminals_ended_by_fkey FOREIGN KEY (ended_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_terminals ADD CONSTRAINT room_terminals_note_check CHECK (char_length(note) <= 40) NOT VALID;
ALTER TABLE room_terminals ADD CONSTRAINT room_terminals_end_check CHECK (active = (ended_at IS NULL)) NOT VALID;
CREATE UNIQUE INDEX room_terminals_staff_active_uq ON room_terminals (staff_id) WHERE active;
CREATE UNIQUE INDEX room_terminals_space_active_uq ON room_terminals (space_id) WHERE active;
CREATE INDEX room_terminals_store_id_fk_idx ON room_terminals (store_id);
CREATE INDEX room_terminals_staff_id_fk_idx ON room_terminals (staff_id);
CREATE INDEX room_terminals_space_id_fk_idx ON room_terminals (space_id);
CREATE INDEX room_terminals_created_by_fk_idx ON room_terminals (created_by);
CREATE INDEX room_terminals_ended_by_fk_idx ON room_terminals (ended_by) WHERE ended_by IS NOT NULL;

COMMENT ON TABLE room_terminals IS '包房技师终端：设备账号（岗位 room_terminal）绑哪一间技师房；解绑只把 active 改成 false（历史留着）。没有金额列';
COMMENT ON COLUMN room_terminals.last_seen_at IS '终端最近一次取数据的时刻（每 15 秒最多记一次）：后台看在不在线';

-- ───────────── ③ 暂停计时 ─────────────
ALTER TABLE technician_sessions ADD COLUMN paused_at timestamptz;
ALTER TABLE technician_sessions ADD COLUMN paused_seconds integer NOT NULL DEFAULT 0;
ALTER TABLE technician_sessions ADD CONSTRAINT technician_sessions_paused_seconds_check CHECK (paused_seconds >= 0) NOT VALID;
ALTER TABLE technician_sessions ADD CONSTRAINT technician_sessions_paused_at_check CHECK (paused_at IS NULL OR status = 'serving') NOT VALID;
COMMENT ON COLUMN technician_sessions.paused_at IS '包房终端暂停计时：正在暂停的这一次从什么时候起；没在暂停为空（下钟、退钟、结账时一并结束）';
COMMENT ON COLUMN technician_sessions.paused_seconds IS '已经结束的几次暂停一共多少秒：计划下钟时刻顺延这么久，按分钟的提成不算这段（RT2）';

CREATE TABLE technician_session_pauses (
  id           bigserial PRIMARY KEY,
  store_id     bigint NOT NULL DEFAULT yuzu_store(),
  session_id   bigint NOT NULL,
  terminal_id  bigint,
  reason       text NOT NULL,
  paused_at    timestamptz NOT NULL,
  paused_by    bigint NOT NULL,
  pause_key    uuid NOT NULL,
  resumed_at   timestamptz,
  resumed_by   bigint,
  resume_key   uuid,
  resume_note  text NOT NULL DEFAULT ''
);
ALTER TABLE technician_session_pauses ADD CONSTRAINT technician_session_pauses_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE technician_session_pauses ADD CONSTRAINT technician_session_pauses_session_id_fkey FOREIGN KEY (session_id) REFERENCES technician_sessions (id) NOT VALID;
ALTER TABLE technician_session_pauses ADD CONSTRAINT technician_session_pauses_terminal_id_fkey FOREIGN KEY (terminal_id) REFERENCES room_terminals (id) NOT VALID;
ALTER TABLE technician_session_pauses ADD CONSTRAINT technician_session_pauses_paused_by_fkey FOREIGN KEY (paused_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE technician_session_pauses ADD CONSTRAINT technician_session_pauses_resumed_by_fkey FOREIGN KEY (resumed_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE technician_session_pauses ADD CONSTRAINT technician_session_pauses_reason_check CHECK (char_length(btrim(reason)) BETWEEN 2 AND 40) NOT VALID;
ALTER TABLE technician_session_pauses ADD CONSTRAINT technician_session_pauses_note_check CHECK (char_length(resume_note) <= 40) NOT VALID;
ALTER TABLE technician_session_pauses ADD CONSTRAINT technician_session_pauses_resume_check CHECK (resumed_at IS NULL OR resumed_at >= paused_at) NOT VALID;
CREATE UNIQUE INDEX technician_session_pauses_pause_key_uq ON technician_session_pauses (pause_key);
CREATE UNIQUE INDEX technician_session_pauses_resume_key_uq ON technician_session_pauses (resume_key) WHERE resume_key IS NOT NULL;
-- 一张钟单同一时刻最多一次没结束的暂停
CREATE UNIQUE INDEX technician_session_pauses_open_uq ON technician_session_pauses (session_id) WHERE resumed_at IS NULL;
CREATE INDEX technician_session_pauses_session_id_fk_idx ON technician_session_pauses (session_id, id);
CREATE INDEX technician_session_pauses_store_id_fk_idx ON technician_session_pauses (store_id);
CREATE INDEX technician_session_pauses_terminal_id_fk_idx ON technician_session_pauses (terminal_id) WHERE terminal_id IS NOT NULL;
CREATE INDEX technician_session_pauses_paused_by_fk_idx ON technician_session_pauses (paused_by);
CREATE INDEX technician_session_pauses_resumed_by_fk_idx ON technician_session_pauses (resumed_by) WHERE resumed_by IS NOT NULL;

COMMENT ON TABLE technician_session_pauses IS '包房终端暂停计时：每一次暂停一行（只追加：恢复时补上恢复时刻与经办人）。没有金额列';
COMMENT ON COLUMN technician_session_pauses.resume_note IS '恢复说明：终端点恢复为空；钟房替终端恢复、下钟 / 退钟 / 结账时自动结束的写明';

-- ───────────── ④ 提交给钟房的申请 ─────────────
CREATE TABLE room_terminal_requests (
  id           bigserial PRIMARY KEY,
  store_id     bigint NOT NULL DEFAULT yuzu_store(),
  terminal_id  bigint NOT NULL,
  space_id     bigint NOT NULL,
  session_id   bigint NOT NULL,
  kind         text NOT NULL,
  reason       text NOT NULL,
  detail       text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'pending',
  client_key   uuid NOT NULL,
  created_by   bigint NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  handled_by   bigint,
  handled_at   timestamptz,
  handle_note  text NOT NULL DEFAULT ''
);
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_terminal_id_fkey FOREIGN KEY (terminal_id) REFERENCES room_terminals (id) NOT VALID;
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_space_id_fkey FOREIGN KEY (space_id) REFERENCES spaces (id) NOT VALID;
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_session_id_fkey FOREIGN KEY (session_id) REFERENCES technician_sessions (id) NOT VALID;
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_handled_by_fkey FOREIGN KEY (handled_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_kind_check CHECK (kind IN ('transfer', 'change_item', 'move_room', 'void', 'add_item')) NOT VALID;
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_status_check CHECK (status IN ('pending', 'done', 'rejected', 'cancelled')) NOT VALID;
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_reason_check CHECK (char_length(btrim(reason)) BETWEEN 2 AND 60) NOT VALID;
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_detail_check CHECK (char_length(detail) <= 60) NOT VALID;
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_note_check CHECK (char_length(handle_note) <= 60) NOT VALID;
ALTER TABLE room_terminal_requests ADD CONSTRAINT room_terminal_requests_handled_check CHECK ((status = 'pending') = (handled_at IS NULL)) NOT VALID;
CREATE UNIQUE INDEX room_terminal_requests_client_key_uq ON room_terminal_requests (client_key);
CREATE INDEX room_terminal_requests_pending_idx ON room_terminal_requests (store_id, id) WHERE status = 'pending';
CREATE INDEX room_terminal_requests_store_id_fk_idx ON room_terminal_requests (store_id);
CREATE INDEX room_terminal_requests_terminal_id_fk_idx ON room_terminal_requests (terminal_id, id);
CREATE INDEX room_terminal_requests_space_id_fk_idx ON room_terminal_requests (space_id, id);
CREATE INDEX room_terminal_requests_session_id_fk_idx ON room_terminal_requests (session_id);
CREATE INDEX room_terminal_requests_created_by_fk_idx ON room_terminal_requests (created_by);
CREATE INDEX room_terminal_requests_handled_by_fk_idx ON room_terminal_requests (handled_by) WHERE handled_by IS NOT NULL;

COMMENT ON TABLE room_terminal_requests IS '包房终端提交给钟房的申请（换技师、换项目、换房、退钟、加项目，RT1）：钟房在房态里办好后标已处理，或驳回。没有金额列';

-- ───────────── ⑤ 呼叫服务 ─────────────
CREATE TABLE room_service_calls (
  id            bigserial PRIMARY KEY,
  store_id      bigint NOT NULL DEFAULT yuzu_store(),
  terminal_id   bigint NOT NULL,
  space_id      bigint NOT NULL,
  target        text NOT NULL,
  note          text NOT NULL DEFAULT '',
  status        text NOT NULL DEFAULT 'pending',
  client_key    uuid NOT NULL,
  created_by    bigint NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  acked_by      bigint,
  acked_at      timestamptz,
  closed_by     bigint,
  closed_at     timestamptz
);
ALTER TABLE room_service_calls ADD CONSTRAINT room_service_calls_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE room_service_calls ADD CONSTRAINT room_service_calls_terminal_id_fkey FOREIGN KEY (terminal_id) REFERENCES room_terminals (id) NOT VALID;
ALTER TABLE room_service_calls ADD CONSTRAINT room_service_calls_space_id_fkey FOREIGN KEY (space_id) REFERENCES spaces (id) NOT VALID;
ALTER TABLE room_service_calls ADD CONSTRAINT room_service_calls_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_service_calls ADD CONSTRAINT room_service_calls_acked_by_fkey FOREIGN KEY (acked_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_service_calls ADD CONSTRAINT room_service_calls_closed_by_fkey FOREIGN KEY (closed_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_service_calls ADD CONSTRAINT room_service_calls_target_check CHECK (target IN ('front', 'bar', 'cleaning', 'service')) NOT VALID;
ALTER TABLE room_service_calls ADD CONSTRAINT room_service_calls_status_check CHECK (status IN ('pending', 'acked', 'done', 'cancelled')) NOT VALID;
ALTER TABLE room_service_calls ADD CONSTRAINT room_service_calls_note_check CHECK (char_length(note) <= 40) NOT VALID;
ALTER TABLE room_service_calls ADD CONSTRAINT room_service_calls_closed_check CHECK ((status IN ('done', 'cancelled')) = (closed_at IS NOT NULL)) NOT VALID;
CREATE UNIQUE INDEX room_service_calls_client_key_uq ON room_service_calls (client_key);
CREATE INDEX room_service_calls_open_idx ON room_service_calls (store_id, id) WHERE status IN ('pending', 'acked');
CREATE INDEX room_service_calls_store_id_fk_idx ON room_service_calls (store_id);
CREATE INDEX room_service_calls_terminal_id_fk_idx ON room_service_calls (terminal_id, id);
CREATE INDEX room_service_calls_space_id_fk_idx ON room_service_calls (space_id, id);
CREATE INDEX room_service_calls_created_by_fk_idx ON room_service_calls (created_by);
CREATE INDEX room_service_calls_acked_by_fk_idx ON room_service_calls (acked_by) WHERE acked_by IS NOT NULL;
CREATE INDEX room_service_calls_closed_by_fk_idx ON room_service_calls (closed_by) WHERE closed_by IS NOT NULL;

COMMENT ON TABLE room_service_calls IS '包房终端的呼叫服务（前台、水吧、保洁、服务台）：待响应 → 已响应 → 已完成，终端可以取消。没有金额列';
