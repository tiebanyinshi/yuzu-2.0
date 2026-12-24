-- 申购先提交先留货、常规物资免审批（店主 2026-12-25 放行，设计见 docs/DEPT_ASSETS.md 第 7 节，E 线；DA6、DA7、DA70 起）：
--   ① request_holds：每一行申购在总仓留了多少货、排在第几个。一行一条，只在锁着那样物料时改，所以两个部门同一秒提交也不会留重；
--   ② request_hold_events：留货怎么变的（提交时留、到货补上、发走、被扣料减掉、库管调给别人……），只追加；
--   ③ purchase_requests 加三列：走哪条路（照旧审批 / 不用审批 / 超量由总经办批）、为什么、提单人写的超量原因；
--   ④ materials.request_free_days：这一样单独设的免审批天数，空 = 照采购规则；
--   ⑤ 审批中心加单据「申购（超量）」；操作编号与「确认作废」加 request_hold（调留货、放掉、重新排队）。
-- 只管升级以后提交的申购：以前的需求单不补留货，照旧从没留出去的结存里发。
-- 外键、CHECK 先 NOT VALID，1118 再 VALIDATE；新表的外键各建索引。
-- 风险已知：只加表，给 purchase_requests、materials 加带常量默认值或可空的列（不重写表），不改已有数据；约束在当时的约束上追加。
-- 回滚：先 docs/rollback/1118_request_holds_validate.down.sql，再 docs/rollback/1117_request_holds.down.sql。

-- ───────────── ① 留货 ─────────────
CREATE SEQUENCE request_hold_queue_seq;
CREATE TABLE request_holds (
  request_line_id  bigint PRIMARY KEY,
  request_id       bigint NOT NULL,
  material_id      bigint NOT NULL,
  queue_no         bigint NOT NULL DEFAULT nextval('request_hold_queue_seq'),
  need_milli       bigint NOT NULL DEFAULT 0,
  held_milli       bigint NOT NULL DEFAULT 0,
  pack_milli       bigint NOT NULL DEFAULT 1,
  paused           text,
  held_since       timestamptz,
  reminded_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
ALTER SEQUENCE request_hold_queue_seq OWNED BY request_holds.queue_no;
ALTER TABLE request_holds ADD CONSTRAINT request_holds_line_fkey FOREIGN KEY (request_line_id) REFERENCES purchase_request_lines (id) NOT VALID;
ALTER TABLE request_holds ADD CONSTRAINT request_holds_request_id_fkey FOREIGN KEY (request_id) REFERENCES purchase_requests (id) NOT VALID;
ALTER TABLE request_holds ADD CONSTRAINT request_holds_material_id_fkey FOREIGN KEY (material_id) REFERENCES materials (id) NOT VALID;
ALTER TABLE request_holds ADD CONSTRAINT request_holds_amount_check
  CHECK (need_milli >= 0 AND held_milli >= 0 AND held_milli <= need_milli AND pack_milli >= 1) NOT VALID;
ALTER TABLE request_holds ADD CONSTRAINT request_holds_paused_check CHECK (paused IS NULL OR (paused IN ('released', 'buy') AND held_milli = 0)) NOT VALID;
ALTER TABLE request_holds ADD CONSTRAINT request_holds_since_check CHECK ((held_milli > 0) = (held_since IS NOT NULL)) NOT VALID;
CREATE INDEX request_holds_open_idx ON request_holds (material_id, queue_no) WHERE need_milli > 0;
CREATE INDEX request_holds_material_id_idx ON request_holds (material_id);
CREATE INDEX request_holds_request_id_idx ON request_holds (request_id);
COMMENT ON TABLE request_holds IS '申购在总仓留的货（docs/DEPT_ASSETS.md 第 7 节）：一行申购一条；只在锁住那样物料的事务里改。同一物料各行的 held_milli 合计不超过总仓结存';
COMMENT ON COLUMN request_holds.queue_no IS '排队的先后：锁住物料以后才取号，先提交的号小。补货从小往大补，减留货从大往小减';
COMMENT ON COLUMN request_holds.need_milli IS '这一行还差多少没发（库存单位的千分之一）= 申请 − 已发 − 已终止；单子撤回、退回、不采购后为 0';
COMMENT ON COLUMN request_holds.held_milli IS '现在给它留着多少（库存单位的千分之一）';
COMMENT ON COLUMN request_holds.pack_milli IS '按整包装留：申请的是采购单位（箱）时 = 1 箱折合多少库存单位的千分之一；按库存单位申请的是 1';
COMMENT ON COLUMN request_holds.paused IS '不再自动留：released 备好没来领、库管放掉了；buy 库管核库时定了转采购，等它自己的货到。空 = 正常排队';
COMMENT ON COLUMN request_holds.held_since IS '从什么时候起留着货；几天没领提醒按它算';

CREATE TABLE request_hold_events (
  id               bigserial PRIMARY KEY,
  request_line_id  bigint NOT NULL,
  request_id       bigint NOT NULL,
  material_id      bigint NOT NULL,
  kind             text NOT NULL,
  delta_milli      bigint NOT NULL,
  held_after_milli bigint NOT NULL,
  reason           text NOT NULL DEFAULT '',
  actor_id         bigint,
  created_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE request_hold_events ADD CONSTRAINT request_hold_events_material_id_fkey FOREIGN KEY (material_id) REFERENCES materials (id) NOT VALID;
ALTER TABLE request_hold_events ADD CONSTRAINT request_hold_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE request_hold_events ADD CONSTRAINT request_hold_events_kind_check
  CHECK (kind IN ('take', 'refill', 'issue', 'free', 'shrink', 'move_out', 'move_in', 'release', 'requeue')) NOT VALID;
ALTER TABLE request_hold_events ADD CONSTRAINT request_hold_events_after_check CHECK (held_after_milli >= 0 AND char_length(reason) <= 200) NOT VALID;
CREATE INDEX request_hold_events_line_idx ON request_hold_events (request_line_id, id);
CREATE INDEX request_hold_events_material_idx ON request_hold_events (material_id, id);
CREATE INDEX request_hold_events_actor_id_idx ON request_hold_events (actor_id) WHERE actor_id IS NOT NULL;
CREATE TRIGGER request_hold_events_append_only BEFORE UPDATE OR DELETE ON request_hold_events
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE request_hold_events IS '留货的变动记录，只追加。需求行、需求单的编号有意不建外键：减别人的留货时手里只有物料的锁，外键会反过来去锁别人的需求单';
COMMENT ON COLUMN request_hold_events.kind IS 'take 提交时留；refill 有货了补上；issue 发走；free 撤回、退回、终止、改单放出来；shrink 总仓不够了从后提交的减；move_out / move_in 库管调给别人；release 没来领、库管放掉；requeue 重新排队';
COMMENT ON COLUMN request_hold_events.actor_id IS '谁操作的；系统自动调的为空';

-- ───────────── ③ 走哪条路 ─────────────
ALTER TABLE purchase_requests ADD COLUMN review_route text NOT NULL DEFAULT 'standard';
ALTER TABLE purchase_requests ADD COLUMN route_note text NOT NULL DEFAULT '';
ALTER TABLE purchase_requests ADD COLUMN over_reason text NOT NULL DEFAULT '';
ALTER TABLE purchase_requests ADD CONSTRAINT purchase_requests_route_check CHECK (review_route IN ('standard', 'auto', 'gmo')) NOT VALID;
ALTER TABLE purchase_requests ADD CONSTRAINT purchase_requests_route_text_check CHECK (char_length(route_note) <= 300 AND char_length(over_reason) <= 200) NOT VALID;
COMMENT ON COLUMN purchase_requests.review_route IS '提交时定的路：standard 照旧（主管确认、核库、采购审核）；auto 常规物资、没超免审批天数，不用审批；gmo 超过免审批天数，由总经办在审批中心批';
COMMENT ON COLUMN purchase_requests.route_note IS '为什么走这条路，页面照着显示';
COMMENT ON COLUMN purchase_requests.over_reason IS '超过免审批天数时提单人写的原因';

-- ───────────── ④ 单样的免审批天数 ─────────────
ALTER TABLE materials ADD COLUMN request_free_days integer;
ALTER TABLE materials ADD CONSTRAINT materials_request_free_days_check CHECK (request_free_days IS NULL OR request_free_days BETWEEN 1 AND 365) NOT VALID;
COMMENT ON COLUMN materials.request_free_days IS '这一样申购多少天的用量以内不用审批；空 = 照采购规则里的免审批天数';

-- ───────────── ⑤ 审批中心与操作编号（在当时的约束上追加） ─────────────
DO $$
DECLARE
  c record;
  expression text;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('approval_rules', 'approval_rules_doc_type_check', 'doc_type', 'request_over'),
    ('approval_requests', 'approval_requests_doc_type_check', 'doc_type', 'request_over'),
    ('approval_requests', 'approval_requests_doc_kind_check', 'doc_kind', 'purchase_request'),
    ('idempotency_keys', 'idempotency_keys_op_type_check', 'op_type', 'request_hold'),
    ('op_fences', 'op_fences_op_type_check', 'op_type', 'request_hold')
  ) AS v (tbl, con, col, val) LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = c.tbl::regclass AND conname = c.con;
    IF expression IS NULL THEN RAISE EXCEPTION '原约束 % 不存在', c.con; END IF;
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', c.tbl, c.con);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR %I IN (%L)) NOT VALID', c.tbl, c.con, expression, c.col, c.val);
  END LOOP;
END $$;
