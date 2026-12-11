-- 房态功能优化（店主 2026-12-11《房态功能优化需求开发文档》10 条，设计见 docs/CRM_ROOM_FLOW.md 第 31–35 节）：
--   ① room_reminders（需求 2）：给房里的客人设提醒（叫醒等），到点由每分钟的任务推给前台、钟房与服务员；处理了记「已完成」，
--      到点还没人处理的算「待处理」。只记提醒，不挂账、不存金额。
--   ② room_clean_tasks（需求 7）：待清房指排给服务员清扫——一键按当班的服务员均匀分，或主管手动指定（手动的覆盖原来的那一条）；
--      清洁完成时把这一条记成已完成。一间房同时只有一条在做的。只记分配，不存金额。
--   ③ room_credit_marks（需求 3）：房里一单的「提成人」「扩钟人」：随登记单（与钟单）记下；改的时候再追加一行（replaces_id 指向被改的那一行），
--      原来的不改不删（只追加，触发器拦）。只是标记，不改计费口径、不参与提成计算（提成照旧按现有规则）。
--   ④ room_registrations 加「VIP 队列」（需求 6）：开单时勾了的登记单 vip = true，vip_level 是当时客人的会员等级（0–9，散客 0），
--      候排补排技师时排在普通单前面（先比等级、再比登记先后，后台能关）；登记以后不改（登记单结束以后整行都改不了，原触发器照旧）。
--   ⑤ space_room_events 加 (store_id, created_at) 索引（需求 9）：排房、下单记录按时间范围跨房间查。
--   ⑥ space_room_events 多四种事件：remind 设提醒、remind_end 提醒处理完 / 取消、credit 填或改提成人 / 扩钟人、clean_assign 指派清扫。
--      房间上的这几样动作照旧记成房间动作的操作编号（space_dispatch / space_state，ref 是这一条事件），「结果待确认」照房态中心原来的查回、作废；
--      约束在当时的表达式上追加（读出原表达式再 OR 上新种类，写法同 162），不照某一份旧名单重建。
-- 各表的 client_key 记下是哪一次操作（一键分配清扫一个编号分几间）；不改 idempotency_keys / op_fences 的类型约束。
-- 外键、CHECK 先 NOT VALID，986 再 VALIDATE；外键各建索引。
-- 风险已知：只加表、加带常量默认值的列（不重写表）、加一个索引；不改现有数据。
-- 回滚：先 docs/rollback/986_room_desk_1211_validate.down.sql，再 docs/rollback/985_room_desk_1211.down.sql。

-- ───────────── ① 客人提醒 ─────────────
CREATE TABLE room_reminders (
  id           bigserial PRIMARY KEY,
  store_id     bigint NOT NULL DEFAULT yuzu_store(),
  client_key   uuid NOT NULL,
  space_id     bigint NOT NULL,
  visit_id     bigint NOT NULL,
  tag_code     text NOT NULL,
  remind_at    timestamptz NOT NULL,
  content      text NOT NULL,
  status       text NOT NULL DEFAULT 'scheduled',
  notified_at  timestamptz,
  created_by   bigint NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  ended_by     bigint,
  ended_at     timestamptz,
  end_note     text NOT NULL DEFAULT ''
);
ALTER TABLE room_reminders ADD CONSTRAINT room_reminders_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE room_reminders ADD CONSTRAINT room_reminders_space_id_fkey FOREIGN KEY (space_id) REFERENCES spaces (id) NOT VALID;
ALTER TABLE room_reminders ADD CONSTRAINT room_reminders_visit_id_fkey FOREIGN KEY (visit_id) REFERENCES visits (id) NOT VALID;
ALTER TABLE room_reminders ADD CONSTRAINT room_reminders_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_reminders ADD CONSTRAINT room_reminders_ended_by_fkey FOREIGN KEY (ended_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_reminders ADD CONSTRAINT room_reminders_status_check CHECK (status IN ('scheduled', 'notified', 'done', 'cancelled')) NOT VALID;
ALTER TABLE room_reminders ADD CONSTRAINT room_reminders_content_check CHECK (char_length(content) BETWEEN 1 AND 60) NOT VALID;
ALTER TABLE room_reminders ADD CONSTRAINT room_reminders_tag_code_check CHECK (char_length(tag_code) BETWEEN 1 AND 16) NOT VALID;
ALTER TABLE room_reminders ADD CONSTRAINT room_reminders_end_note_check CHECK (char_length(end_note) <= 60) NOT VALID;
ALTER TABLE room_reminders ADD CONSTRAINT room_reminders_ended_check CHECK ((status IN ('done', 'cancelled')) = (ended_at IS NOT NULL) AND (ended_at IS NULL) = (ended_by IS NULL)) NOT VALID;
ALTER TABLE room_reminders ADD CONSTRAINT room_reminders_notified_check CHECK (status <> 'notified' OR notified_at IS NOT NULL) NOT VALID;
CREATE UNIQUE INDEX room_reminders_client_key_uq ON room_reminders (client_key);
CREATE INDEX room_reminders_open_idx ON room_reminders (store_id, remind_at) WHERE status IN ('scheduled', 'notified');
CREATE INDEX room_reminders_store_time_idx ON room_reminders (store_id, remind_at);
CREATE INDEX room_reminders_store_id_fk_idx ON room_reminders (store_id);
CREATE INDEX room_reminders_space_id_fk_idx ON room_reminders (space_id, id);
CREATE INDEX room_reminders_visit_id_fk_idx ON room_reminders (visit_id);
CREATE INDEX room_reminders_created_by_fk_idx ON room_reminders (created_by);
CREATE INDEX room_reminders_ended_by_fk_idx ON room_reminders (ended_by) WHERE ended_by IS NOT NULL;

COMMENT ON TABLE room_reminders IS '客人提醒（房态优化需求 2，叫醒等）：哪间房、哪张手牌、几点提醒什么；到点推给前台、钟房与服务员（notified_at），处理了记已完成、不要了记取消。没有金额列';
COMMENT ON COLUMN room_reminders.client_key IS '设提醒时的操作编号（同一编号原样重提返回这一行）';
COMMENT ON COLUMN room_reminders.tag_code IS '设提醒时客人的手牌号（快照）';
COMMENT ON COLUMN room_reminders.remind_at IS '几点提醒（门店时区按分钟设）';
COMMENT ON COLUMN room_reminders.content IS '提醒什么（叫醒服务、备注）';
COMMENT ON COLUMN room_reminders.status IS 'scheduled 还没到点 / notified 到点已推送、还没人处理（记录里写「待处理」）/ done 已完成 / cancelled 取消了';
COMMENT ON COLUMN room_reminders.notified_at IS '到点推送的时刻（每分钟的任务记，同一条只推一次）';
COMMENT ON COLUMN room_reminders.end_note IS '处理或取消时写的说明（选填）';

-- ───────────── ② 待清房指排清扫 ─────────────
CREATE TABLE room_clean_tasks (
  id           bigserial PRIMARY KEY,
  store_id     bigint NOT NULL DEFAULT yuzu_store(),
  client_key   uuid NOT NULL,
  space_id     bigint NOT NULL,
  dirty_since  timestamptz NOT NULL,
  assignee_id  bigint NOT NULL,
  mode         text NOT NULL,
  status       text NOT NULL DEFAULT 'assigned',
  assigned_by  bigint NOT NULL,
  assigned_at  timestamptz NOT NULL DEFAULT now(),
  ended_by     bigint,
  ended_at     timestamptz
);
ALTER TABLE room_clean_tasks ADD CONSTRAINT room_clean_tasks_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE room_clean_tasks ADD CONSTRAINT room_clean_tasks_space_id_fkey FOREIGN KEY (space_id) REFERENCES spaces (id) NOT VALID;
ALTER TABLE room_clean_tasks ADD CONSTRAINT room_clean_tasks_assignee_id_fkey FOREIGN KEY (assignee_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_clean_tasks ADD CONSTRAINT room_clean_tasks_assigned_by_fkey FOREIGN KEY (assigned_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_clean_tasks ADD CONSTRAINT room_clean_tasks_ended_by_fkey FOREIGN KEY (ended_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_clean_tasks ADD CONSTRAINT room_clean_tasks_mode_check CHECK (mode IN ('auto', 'manual')) NOT VALID;
ALTER TABLE room_clean_tasks ADD CONSTRAINT room_clean_tasks_status_check CHECK (status IN ('assigned', 'done', 'replaced', 'dropped')) NOT VALID;
ALTER TABLE room_clean_tasks ADD CONSTRAINT room_clean_tasks_ended_check CHECK ((status = 'assigned') = (ended_at IS NULL) AND (ended_at IS NULL) = (ended_by IS NULL)) NOT VALID;
CREATE UNIQUE INDEX room_clean_tasks_key_space_uq ON room_clean_tasks (client_key, space_id);
CREATE UNIQUE INDEX room_clean_tasks_open_space_uq ON room_clean_tasks (space_id) WHERE status = 'assigned';
CREATE INDEX room_clean_tasks_store_time_idx ON room_clean_tasks (store_id, assigned_at);
CREATE INDEX room_clean_tasks_store_id_fk_idx ON room_clean_tasks (store_id);
CREATE INDEX room_clean_tasks_space_id_fk_idx ON room_clean_tasks (space_id, id);
CREATE INDEX room_clean_tasks_assignee_id_fk_idx ON room_clean_tasks (assignee_id) WHERE status = 'assigned';
CREATE INDEX room_clean_tasks_assignee_all_idx ON room_clean_tasks (assignee_id);
CREATE INDEX room_clean_tasks_assigned_by_fk_idx ON room_clean_tasks (assigned_by);
CREATE INDEX room_clean_tasks_ended_by_fk_idx ON room_clean_tasks (ended_by) WHERE ended_by IS NOT NULL;

COMMENT ON TABLE room_clean_tasks IS '待清房指排清扫（房态优化需求 7）：哪间待清的房交给哪位服务员打扫；一键均匀分（auto）或主管手动指定（manual，覆盖原来的）；清洁完成时记已完成。没有金额列';
COMMENT ON COLUMN room_clean_tasks.client_key IS '分配时的操作编号：一键分配一个编号分几间（每间一行），手动指定一个编号一间；同一编号原样重提返回原来那几行';
COMMENT ON COLUMN room_clean_tasks.dirty_since IS '这间房从什么时候起待清（分配时看到的那一次；房间清洁完成、又待清是新的一次）';
COMMENT ON COLUMN room_clean_tasks.status IS 'assigned 在做 / done 清洁完成 / replaced 被手动指定给了别人（新的一行接着做）/ dropped 房间不再待清（标维修等）没打扫就结束';
COMMENT ON COLUMN room_clean_tasks.ended_by IS '清洁完成：点「清洁完成」的人；replaced：改派的主管；dropped：让房间不再待清的人';

-- ───────────── ③ 提成人、扩钟人 ─────────────
CREATE TABLE room_credit_marks (
  id              bigserial PRIMARY KEY,
  store_id        bigint NOT NULL DEFAULT yuzu_store(),
  client_key      uuid NOT NULL,
  registration_id bigint NOT NULL,
  session_id      bigint,
  kind            text NOT NULL,
  person_no       text NOT NULL,
  person_name     text NOT NULL,
  note            text NOT NULL DEFAULT '',
  replaces_id     bigint,
  created_by      bigint NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE room_credit_marks ADD CONSTRAINT room_credit_marks_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE room_credit_marks ADD CONSTRAINT room_credit_marks_registration_id_fkey FOREIGN KEY (registration_id) REFERENCES room_registrations (id) NOT VALID;
ALTER TABLE room_credit_marks ADD CONSTRAINT room_credit_marks_session_id_fkey FOREIGN KEY (session_id) REFERENCES technician_sessions (id) NOT VALID;
ALTER TABLE room_credit_marks ADD CONSTRAINT room_credit_marks_replaces_id_fkey FOREIGN KEY (replaces_id) REFERENCES room_credit_marks (id) NOT VALID;
ALTER TABLE room_credit_marks ADD CONSTRAINT room_credit_marks_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_credit_marks ADD CONSTRAINT room_credit_marks_kind_check CHECK (kind IN ('commission', 'extend')) NOT VALID;
ALTER TABLE room_credit_marks ADD CONSTRAINT room_credit_marks_person_check CHECK (char_length(person_no) <= 32 AND char_length(person_name) <= 32 AND (person_no = '') = (person_name = '')) NOT VALID;
ALTER TABLE room_credit_marks ADD CONSTRAINT room_credit_marks_note_check CHECK (char_length(note) <= 60) NOT VALID;
CREATE UNIQUE INDEX room_credit_marks_client_key_uq ON room_credit_marks (client_key);
CREATE UNIQUE INDEX room_credit_marks_replaces_uq ON room_credit_marks (replaces_id) WHERE replaces_id IS NOT NULL;
CREATE INDEX room_credit_marks_store_time_idx ON room_credit_marks (store_id, created_at);
CREATE INDEX room_credit_marks_store_id_fk_idx ON room_credit_marks (store_id);
CREATE INDEX room_credit_marks_registration_id_fk_idx ON room_credit_marks (registration_id, id);
CREATE INDEX room_credit_marks_session_id_fk_idx ON room_credit_marks (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX room_credit_marks_created_by_fk_idx ON room_credit_marks (created_by);
CREATE TRIGGER room_credit_marks_append_only BEFORE UPDATE OR DELETE ON room_credit_marks
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

COMMENT ON TABLE room_credit_marks IS '房里一单的提成人、扩钟人（房态优化需求 3）：只追加；改的时候追加一行、replaces_id 指向被改的那一行，最新的一行是现在的。只是标记，不改计费、不参与提成计算。没有金额列';
COMMENT ON COLUMN room_credit_marks.session_id IS '扩钟人记在哪一钟（钟单）上；提成人记在整张登记单上时为空';
COMMENT ON COLUMN room_credit_marks.kind IS 'commission 提成人 / extend 扩钟人';
COMMENT ON COLUMN room_credit_marks.person_no IS '工号（员工名单的工号、系统账号的登录名或技师工号，当时的快照）；清掉时是空字符串';
COMMENT ON COLUMN room_credit_marks.person_name IS '姓名（当时的快照）；清掉时是空字符串';
COMMENT ON COLUMN room_credit_marks.note IS '改的原因（更正时必填，第一次填选填）';
COMMENT ON COLUMN room_credit_marks.replaces_id IS '这一行改的是哪一行（第一次填为空）；一行只能被改一次，再改接着改最新的';

-- ───────────── ④ 登记单的 VIP 队列 ─────────────
ALTER TABLE room_registrations ADD COLUMN vip boolean NOT NULL DEFAULT false;
ALTER TABLE room_registrations ADD COLUMN vip_level smallint NOT NULL DEFAULT 0;
ALTER TABLE room_registrations ADD CONSTRAINT room_registrations_vip_level_check CHECK (vip_level BETWEEN 0 AND 9 AND (vip OR vip_level = 0)) NOT VALID;
COMMENT ON COLUMN room_registrations.vip IS 'VIP 队列（房态优化需求 6）：开单时勾了「加入 VIP 队列」；候排补排技师时排在普通单前面';
COMMENT ON COLUMN room_registrations.vip_level IS 'VIP 等级：开单时客人的会员等级（L0–L6 记 0–6，散客 0）；同是 VIP 的先比等级（后台能关）再比登记先后';

-- ───────────── ⑤ 排房、下单记录按时间查 ─────────────
CREATE INDEX space_room_events_store_created_idx ON space_room_events (store_id, created_at);

-- ───────────── ⑥ 房间事件多四种 ─────────────
DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
   WHERE conrelid = 'space_room_events'::regclass AND conname = 'space_room_events_kind_check';
  IF expression IS NULL THEN RAISE EXCEPTION '找不到 space_room_events 的事件种类约束'; END IF;
  ALTER TABLE space_room_events DROP CONSTRAINT space_room_events_kind_check;
  EXECUTE format('ALTER TABLE space_room_events ADD CONSTRAINT space_room_events_kind_check CHECK ((%s) OR kind IN (''remind'', ''remind_end'', ''credit'', ''clean_assign'')) NOT VALID', expression);
END $$;
