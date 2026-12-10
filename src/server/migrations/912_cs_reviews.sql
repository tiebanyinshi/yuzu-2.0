-- CRM「客服」板块 · 差评评查与部门联动（店主 2026-12-09 交《客服部差评评查台》数据代码包并定 KF1–KF6，docs/CS_REVIEWS.md）：
--   ① 组织架构加固定部门「客服部」（cs，挂在总经办下）与「负责人」「员工」两个岗位（与 src/shared/positions.ts 一致）；
--     已经有人在组织架构里建过叫「客服部」的部门：那个改名加「（自建）」，免得同名（照 777 的做法）；
--   ② 新权限「差评评查 · 管理」csReview.manage：岗位的建议权限给总经办、客服部负责人与员工（与 positionDefaults 一致）；
--   ③ 差评 cs_reviews：登记后内容不改，只改评查状态（按顺序走，KF4）、结论与责任人，带版本；
--     评查流水 cs_review_events：登记、评查、转发、部门回复，只追加；
--     抄送 cs_review_sends（一次登记 / 转发 / 评查更新）、cs_review_send_items（涉及哪几条）、cs_review_recipients（发给谁、抄送哪个部门的负责人、谁看过）；
--   ④ 站内通知 oa_notifications 的种类在当时的表达式上追加 cs_review（照 824 的写法读出来再 OR 上，不照旧名单重建）。
-- 不加操作编号类型：新表自带 client_key 唯一（同编号原样重提返回原来的结果）。外键、CHECK 先 NOT VALID，913 再 VALIDATE。
-- 风险已知：新建五张表；放宽一条约束；加一个部门、两个岗位与几行建议权限，不改已有的岗位、账号与权限。
-- 回滚：docs/rollback/913_cs_reviews_validate.down.sql、docs/rollback/912_cs_reviews.down.sql。

-- ───────────── 客服部与岗位 ─────────────

UPDATE org_departments SET name = left(name, 36) || '（自建）', version = version + 1
WHERE key ~ '^x[a-z]{9}$' AND lower(btrim(name)) = '客服部';

INSERT INTO org_departments (key, name, sort, parent_key) VALUES ('cs', '客服部', 180, 'gmo') ON CONFLICT (key) DO NOTHING;

INSERT INTO position_catalog (key, department, title, level, sort, all_permissions) VALUES
  ('cs.lead', 'cs', '客服部负责人', 'senior', 330, false),
  ('cs.staff', 'cs', '客服部员工', 'admin', 340, false)
ON CONFLICT (key) DO NOTHING;

-- 建议权限：客服部两个岗位按 POSITION_DEFAULTS（负责人另有自建部门负责人那几样），总经办按 gmoDefaults 多一项差评评查
INSERT INTO position_suggestions (position_key, permission)
SELECT 'cs.lead', p FROM unnest(ARRAY['guide.view', 'device.view', 'print.network', 'approval.act', 'staff.dept', 'hr.attendanceDept', 'academy.coach', 'csReview.manage']) AS p
ON CONFLICT DO NOTHING;
INSERT INTO position_suggestions (position_key, permission)
SELECT 'cs.staff', p FROM unnest(ARRAY['guide.view', 'device.view', 'print.network', 'csReview.manage']) AS p
ON CONFLICT DO NOTHING;
INSERT INTO position_suggestions (position_key, permission)
SELECT 'gmo', 'csReview.manage' WHERE EXISTS (SELECT 1 FROM position_catalog WHERE key = 'gmo')
ON CONFLICT DO NOTHING;

-- ───────────── 差评 ─────────────

CREATE TABLE cs_reviews (
  id          bigserial PRIMARY KEY,
  store_id    bigint NOT NULL DEFAULT yuzu_store(),
  client_key  uuid NOT NULL UNIQUE,
  occurred_on date NOT NULL,
  dept_key    text NOT NULL,
  dept_name   text NOT NULL,
  content     text NOT NULL,
  summary     text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'pending',
  note        text NOT NULL DEFAULT '',
  owner_name  text NOT NULL DEFAULT '',
  version     integer NOT NULL DEFAULT 1,
  synthetic   boolean NOT NULL DEFAULT false,
  created_by  bigint NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE cs_reviews ADD CONSTRAINT cs_reviews_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE cs_reviews ADD CONSTRAINT cs_reviews_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE cs_reviews ADD CONSTRAINT cs_reviews_dept_key_check CHECK (dept_key ~ '^[a-z]{1,12}$') NOT VALID;
ALTER TABLE cs_reviews ADD CONSTRAINT cs_reviews_dept_name_check CHECK (char_length(btrim(dept_name)) BETWEEN 1 AND 40) NOT VALID;
ALTER TABLE cs_reviews ADD CONSTRAINT cs_reviews_content_check CHECK (char_length(btrim(content)) BETWEEN 1 AND 1000) NOT VALID;
ALTER TABLE cs_reviews ADD CONSTRAINT cs_reviews_summary_check CHECK (char_length(summary) <= 1000) NOT VALID;
ALTER TABLE cs_reviews ADD CONSTRAINT cs_reviews_status_check CHECK (status IN ('pending', 'checking', 'rectifying', 'closed')) NOT VALID;
ALTER TABLE cs_reviews ADD CONSTRAINT cs_reviews_note_check CHECK (char_length(note) <= 1000) NOT VALID;
ALTER TABLE cs_reviews ADD CONSTRAINT cs_reviews_owner_name_check CHECK (char_length(owner_name) <= 40) NOT VALID;
ALTER TABLE cs_reviews ADD CONSTRAINT cs_reviews_version_check CHECK (version >= 1) NOT VALID;
-- 非「待评查」都要写结论（KF4）
ALTER TABLE cs_reviews ADD CONSTRAINT cs_reviews_note_required_check CHECK (status = 'pending' OR char_length(btrim(note)) > 0) NOT VALID;
CREATE INDEX cs_reviews_store_date_idx ON cs_reviews (store_id, occurred_on DESC, id DESC);
CREATE INDEX cs_reviews_open_idx ON cs_reviews (store_id, created_at) WHERE status <> 'closed';
CREATE INDEX cs_reviews_dept_idx ON cs_reviews (store_id, dept_key, occurred_on DESC);
CREATE INDEX cs_reviews_created_by_idx ON cs_reviews (created_by);
COMMENT ON TABLE cs_reviews IS '客服部登记的各部门差评（KF1–KF6）：内容登记后不改，只按顺序改评查状态、结论与责任人；不删';
COMMENT ON COLUMN cs_reviews.occurred_on IS '差评发生的日期（顾客反馈的那一天，不是登记时间）';
COMMENT ON COLUMN cs_reviews.dept_key IS '关于哪个部门：组织架构的部门键（内置的或 x + 9 个小写字母的自建部门）';
COMMENT ON COLUMN cs_reviews.dept_name IS '登记时的部门名（快照：部门以后改名不影响旧差评）';
COMMENT ON COLUMN cs_reviews.summary IS '客服部的总结：原因、影响与初步改进方向';
COMMENT ON COLUMN cs_reviews.status IS 'pending 待评查 → checking 已核实 → rectifying 整改中 / closed 已闭环；rectifying → closed；closed 是终态';
COMMENT ON COLUMN cs_reviews.note IS '评查结论（非待评查必填）';
COMMENT ON COLUMN cs_reviews.owner_name IS '责任人（自由文字，如「客服部」「前厅部负责人」）';
COMMENT ON COLUMN cs_reviews.version IS '每次评查更新加 1：页面带着看到的版本改，别人先改过就拒绝';
COMMENT ON COLUMN cs_reviews.synthetic IS '演示数据（seed-cs-reviews-demo 写的）';

-- 保护：不能删；登记的内容不改；状态只能按顺序往下走（服务端同样核对，这里兜底）
CREATE FUNCTION yuzu_cs_review_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '差评不能删除' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.client_key, NEW.occurred_on, NEW.dept_key, NEW.dept_name, NEW.content, NEW.summary, NEW.synthetic, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.client_key, OLD.occurred_on, OLD.dept_key, OLD.dept_name, OLD.content, OLD.summary, OLD.synthetic, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '差评登记以后内容不能改，只能更新评查' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION '已闭环的差评不能再改' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status = 'checking')
    OR (OLD.status = 'checking' AND NEW.status IN ('rectifying', 'closed'))
    OR (OLD.status = 'rectifying' AND NEW.status = 'closed')) THEN
    RAISE EXCEPTION '评查状态只能按顺序往下走' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER cs_reviews_guard BEFORE UPDATE OR DELETE ON cs_reviews FOR EACH ROW EXECUTE FUNCTION yuzu_cs_review_guard();

-- ───────────── 抄送 ─────────────

CREATE TABLE cs_review_sends (
  id         bigserial PRIMARY KEY,
  store_id   bigint NOT NULL DEFAULT yuzu_store(),
  client_key uuid NOT NULL,
  kind       text NOT NULL,
  note       text NOT NULL DEFAULT '',
  due_at     timestamptz,
  staff_id   bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE cs_review_sends ADD CONSTRAINT cs_review_sends_store_id_fkey FOREIGN KEY (store_id) REFERENCES stores (id) NOT VALID;
ALTER TABLE cs_review_sends ADD CONSTRAINT cs_review_sends_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE cs_review_sends ADD CONSTRAINT cs_review_sends_kind_check CHECK (kind IN ('submit', 'forward', 'review')) NOT VALID;
ALTER TABLE cs_review_sends ADD CONSTRAINT cs_review_sends_note_check CHECK (char_length(note) <= 500) NOT VALID;
ALTER TABLE cs_review_sends ADD CONSTRAINT cs_review_sends_due_check CHECK (due_at IS NULL OR kind = 'forward') NOT VALID;
-- 一个操作编号一次发送（登记那一次用差评的编号）
CREATE UNIQUE INDEX cs_review_sends_client_key_uq ON cs_review_sends (client_key);
CREATE INDEX cs_review_sends_store_idx ON cs_review_sends (store_id, id DESC);
CREATE INDEX cs_review_sends_staff_id_idx ON cs_review_sends (staff_id);
COMMENT ON TABLE cs_review_sends IS '差评的一次发送：登记（submit）、转发（forward）、评查更新与批量闭环（review）；每次都强制抄送涉及部门的负责人（KF8）；只追加';
COMMENT ON COLUMN cs_review_sends.note IS '转发备注（登记、评查更新为空）';
COMMENT ON COLUMN cs_review_sends.due_at IS '转发时选的反馈时限：到点还没回复的标红（KF9）；不限为空';

CREATE TABLE cs_review_send_items (
  send_id   bigint NOT NULL,
  review_id bigint NOT NULL,
  PRIMARY KEY (send_id, review_id)
);
ALTER TABLE cs_review_send_items ADD CONSTRAINT cs_review_send_items_send_id_fkey FOREIGN KEY (send_id) REFERENCES cs_review_sends (id) NOT VALID;
ALTER TABLE cs_review_send_items ADD CONSTRAINT cs_review_send_items_review_id_fkey FOREIGN KEY (review_id) REFERENCES cs_reviews (id) NOT VALID;
CREATE INDEX cs_review_send_items_review_id_idx ON cs_review_send_items (review_id, send_id);
COMMENT ON TABLE cs_review_send_items IS '一次发送涉及哪几条差评；只追加';

CREATE TABLE cs_review_recipients (
  id        bigserial PRIMARY KEY,
  send_id   bigint NOT NULL,
  role      text NOT NULL,
  staff_id  bigint,
  dept_key  text,
  name      text NOT NULL,
  read_at   timestamptz
);
ALTER TABLE cs_review_recipients ADD CONSTRAINT cs_review_recipients_send_id_fkey FOREIGN KEY (send_id) REFERENCES cs_review_sends (id) NOT VALID;
ALTER TABLE cs_review_recipients ADD CONSTRAINT cs_review_recipients_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE cs_review_recipients ADD CONSTRAINT cs_review_recipients_role_check CHECK (role IN ('to', 'cc')) NOT VALID;
-- 收件人是一位员工；抄送是某个部门的负责人（没有负责人时 staff_id 为空，记「没有负责人」）
ALTER TABLE cs_review_recipients ADD CONSTRAINT cs_review_recipients_shape_check
  CHECK ((role = 'to' AND staff_id IS NOT NULL AND dept_key IS NULL) OR (role = 'cc' AND dept_key IS NOT NULL)) NOT VALID;
ALTER TABLE cs_review_recipients ADD CONSTRAINT cs_review_recipients_name_check CHECK (char_length(name) BETWEEN 1 AND 80) NOT VALID;
ALTER TABLE cs_review_recipients ADD CONSTRAINT cs_review_recipients_read_check CHECK (read_at IS NULL OR staff_id IS NOT NULL) NOT VALID;
CREATE UNIQUE INDEX cs_review_recipients_cc_uq ON cs_review_recipients (send_id, dept_key) WHERE role = 'cc';
CREATE UNIQUE INDEX cs_review_recipients_to_uq ON cs_review_recipients (send_id, staff_id) WHERE role = 'to';
CREATE INDEX cs_review_recipients_send_id_idx ON cs_review_recipients (send_id);
CREATE INDEX cs_review_recipients_staff_id_idx ON cs_review_recipients (staff_id, read_at);
COMMENT ON TABLE cs_review_recipients IS '一次发送的收件人（to）与强制抄送的部门负责人（cc，按差评所在部门带出、不能取消）；只能记一次「看过」（KF10）';
COMMENT ON COLUMN cs_review_recipients.dept_key IS '抄送的是哪个部门的负责人';
COMMENT ON COLUMN cs_review_recipients.name IS '发送那一刻的姓名（快照）；部门没有负责人时写「没有负责人」';
COMMENT ON COLUMN cs_review_recipients.read_at IS '这位员工在「差评公示」里打开过这次发送涉及的差评';

CREATE FUNCTION yuzu_cs_review_recipient_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '抄送记录不能删除' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.read_at IS NOT NULL OR (NEW.id, NEW.send_id, NEW.role, NEW.staff_id, NEW.dept_key, NEW.name)
     IS DISTINCT FROM (OLD.id, OLD.send_id, OLD.role, OLD.staff_id, OLD.dept_key, OLD.name) THEN
    RAISE EXCEPTION '抄送记录只能记一次看过' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER cs_review_recipients_guard BEFORE UPDATE OR DELETE ON cs_review_recipients FOR EACH ROW EXECUTE FUNCTION yuzu_cs_review_recipient_guard();

-- ───────────── 评查流水 ─────────────

CREATE TABLE cs_review_events (
  id         bigserial PRIMARY KEY,
  review_id  bigint NOT NULL,
  client_key uuid NOT NULL,
  kind       text NOT NULL,
  status     text,
  note       text NOT NULL DEFAULT '',
  owner_name text NOT NULL DEFAULT '',
  plan_date  date,
  send_id    bigint,
  staff_id   bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE cs_review_events ADD CONSTRAINT cs_review_events_review_id_fkey FOREIGN KEY (review_id) REFERENCES cs_reviews (id) NOT VALID;
ALTER TABLE cs_review_events ADD CONSTRAINT cs_review_events_send_id_fkey FOREIGN KEY (send_id) REFERENCES cs_review_sends (id) NOT VALID;
ALTER TABLE cs_review_events ADD CONSTRAINT cs_review_events_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE cs_review_events ADD CONSTRAINT cs_review_events_kind_check CHECK (kind IN ('submit', 'review', 'forward', 'reply')) NOT VALID;
ALTER TABLE cs_review_events ADD CONSTRAINT cs_review_events_status_check
  CHECK ((kind IN ('submit', 'review')) = (status IS NOT NULL) AND (status IS NULL OR status IN ('pending', 'checking', 'rectifying', 'closed'))) NOT VALID;
ALTER TABLE cs_review_events ADD CONSTRAINT cs_review_events_note_check CHECK (char_length(note) <= 1000) NOT VALID;
ALTER TABLE cs_review_events ADD CONSTRAINT cs_review_events_owner_name_check CHECK (char_length(owner_name) <= 40) NOT VALID;
ALTER TABLE cs_review_events ADD CONSTRAINT cs_review_events_reply_check CHECK (kind <> 'reply' OR char_length(btrim(note)) > 0) NOT VALID;
ALTER TABLE cs_review_events ADD CONSTRAINT cs_review_events_plan_check CHECK (plan_date IS NULL OR kind = 'reply') NOT VALID;
-- 同一个操作编号对同一条差评只记一笔（批量闭环一个编号记几条）
CREATE UNIQUE INDEX cs_review_events_key_uq ON cs_review_events (client_key, review_id);
CREATE INDEX cs_review_events_review_idx ON cs_review_events (review_id, id);
CREATE INDEX cs_review_events_send_id_idx ON cs_review_events (send_id);
CREATE INDEX cs_review_events_staff_id_idx ON cs_review_events (staff_id);
COMMENT ON TABLE cs_review_events IS '差评的评查流水（时间线与详情的唯一来源）：登记、评查更新、转发、部门负责人回复整改；只追加';
COMMENT ON COLUMN cs_review_events.status IS '登记、评查更新之后的状态；转发、回复为空';
COMMENT ON COLUMN cs_review_events.note IS '评查结论 / 转发备注 / 回复的整改措施';
COMMENT ON COLUMN cs_review_events.plan_date IS '部门回复的预计完成日期（选填）';

CREATE FUNCTION yuzu_cs_review_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% 只追加，不能改、不能删', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER cs_review_events_append_only BEFORE UPDATE OR DELETE ON cs_review_events FOR EACH ROW EXECUTE FUNCTION yuzu_cs_review_append_only();
CREATE TRIGGER cs_review_sends_append_only BEFORE UPDATE OR DELETE ON cs_review_sends FOR EACH ROW EXECUTE FUNCTION yuzu_cs_review_append_only();
CREATE TRIGGER cs_review_send_items_append_only BEFORE UPDATE OR DELETE ON cs_review_send_items FOR EACH ROW EXECUTE FUNCTION yuzu_cs_review_append_only();

-- ───────────── 站内通知的种类 ─────────────

DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
    FROM pg_constraint
   WHERE conrelid = 'oa_notifications'::regclass AND conname = 'oa_notifications_kind_check';
  IF expression IS NULL THEN
    RAISE EXCEPTION '找不到 oa_notifications.oa_notifications_kind_check 约束';
  END IF;
  ALTER TABLE oa_notifications DROP CONSTRAINT oa_notifications_kind_check;
  EXECUTE format('ALTER TABLE oa_notifications ADD CONSTRAINT oa_notifications_kind_check CHECK ((%s) OR kind IN (''cs_review'')) NOT VALID', expression);
END $$;
