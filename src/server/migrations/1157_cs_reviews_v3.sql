-- 差评公示三步流程改造与修改权升级（店主 2026-12-26 拍板 1A/2A/3A+保留/4A+4R-A/5A/5V-A，#1027，docs/CS_REVIEWS.md）：
--   ① 新表 cs_review_cc_staff(review_id, dept_key, staff_id, created_at)：记录登记或编辑差评时按涉及部门展开勾选抄送并赋予「部门回复」权限的在职员工；
--   ② 放宽 cs_review_departments 与 cs_review_cc_staff 的触发器：仅允许在对应差评未闭环时受控更新，已闭环后锁死只读；
--   ③ 更新 yuzu_cs_review_guard()：
--      · 未闭环差评允许修改登记信息（日期、部门、内容、总结）与评查信息，且允许填好对客回复后一步直接进入 closed（仍禁止状态倒退）；
--      · 已闭环差评仅允许修改对客回复与责任人（note / owner_name / owner_staff_ids / version / updated_at），原始差评事实只读、严禁 DELETE；
--   ④ cs_review_events.kind 与 cs_review_sends.kind 约束追加 edit（大客户部未闭环编辑差评及新增部门/人员补送抄送）；
-- 外键与 CHECK 先 NOT VALID，由 1158_cs_reviews_v3_validate.sql（-- yuzu:no-transaction）统一 VALIDATE。
-- 风险已知：新建关联表、替换差评保护触发器并在原约束上追加 edit，不改任何已有差评、流水或抄送数据。
-- 回滚：先 docs/rollback/1158_cs_reviews_v3_validate.down.sql，再 docs/rollback/1157_cs_reviews_v3.down.sql。

-- ───────────── ① 登记/编辑按部门展开勾选抄送员工表 ─────────────

CREATE TABLE cs_review_cc_staff (
  review_id  bigint NOT NULL,
  dept_key   text NOT NULL,
  staff_id   bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (review_id, dept_key, staff_id)
);

ALTER TABLE cs_review_cc_staff ADD CONSTRAINT cs_review_cc_staff_review_id_fkey
  FOREIGN KEY (review_id) REFERENCES cs_reviews (id) NOT VALID;
ALTER TABLE cs_review_cc_staff ADD CONSTRAINT cs_review_cc_staff_staff_id_fkey
  FOREIGN KEY (staff_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE cs_review_cc_staff ADD CONSTRAINT cs_review_cc_staff_dept_key_check
  CHECK (dept_key ~ '^[a-z]{1,12}$') NOT VALID;

CREATE INDEX cs_review_cc_staff_staff_idx ON cs_review_cc_staff (staff_id, review_id);
CREATE INDEX cs_review_cc_staff_dept_idx ON cs_review_cc_staff (review_id, dept_key);

COMMENT ON TABLE cs_review_cc_staff IS '差评登记或编辑时按涉及部门展开勾选抄送的员工（迁移 1157）：与涉及部门负责人共同享有该条差评的部门回复权限；未闭环前可随编辑调整，已闭环后锁死只读';
COMMENT ON COLUMN cs_review_cc_staff.review_id IS '关联的差评编号';
COMMENT ON COLUMN cs_review_cc_staff.dept_key IS '勾选该员工时对应的涉及部门键';
COMMENT ON COLUMN cs_review_cc_staff.staff_id IS '被勾选抄送并享有回复权限的员工编号';

-- ───────────── ② 涉及部门与抄送员工子表：未闭环允许调整，闭环后锁死只读 ─────────────

CREATE OR REPLACE FUNCTION yuzu_cs_review_child_open_only() RETURNS trigger AS $$
DECLARE
  st text;
BEGIN
  SELECT status INTO st FROM cs_reviews WHERE id = OLD.review_id;
  IF st = 'closed' THEN
    RAISE EXCEPTION '已闭环的差评不能再改涉及部门或抄送员工' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS cs_review_departments_append_only ON cs_review_departments;
CREATE TRIGGER cs_review_departments_open_only
  BEFORE UPDATE OR DELETE ON cs_review_departments
  FOR EACH ROW EXECUTE FUNCTION yuzu_cs_review_child_open_only();

CREATE TRIGGER cs_review_cc_staff_open_only
  BEFORE UPDATE OR DELETE ON cs_review_cc_staff
  FOR EACH ROW EXECUTE FUNCTION yuzu_cs_review_child_open_only();

-- ───────────── ③ 差评主表保护触发器：一步闭环 + 未闭环可改 + 闭环后仅改对客回复 ─────────────

CREATE OR REPLACE FUNCTION yuzu_cs_review_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '差评不能删除' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.client_key, NEW.synthetic, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.client_key, OLD.synthetic, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '差评标识与登记元数据不能改' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'closed' THEN
    IF NEW.status IS DISTINCT FROM 'closed' THEN
      RAISE EXCEPTION '已闭环的差评不能退回未闭环状态' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.occurred_on, NEW.dept_key, NEW.dept_name, NEW.content, NEW.summary)
       IS DISTINCT FROM (OLD.occurred_on, OLD.dept_key, OLD.dept_name, OLD.content, OLD.summary) THEN
      RAISE EXCEPTION '已闭环的差评只能修改对客回复与责任人，不能修改原始差评内容或部门' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('checking', 'rectifying', 'closed'))
    OR (OLD.status = 'checking' AND NEW.status IN ('rectifying', 'closed'))
    OR (OLD.status = 'rectifying' AND NEW.status = 'closed')) THEN
    RAISE EXCEPTION '评查状态只能按顺序往下走' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ───────────── ④ 流水与发送种类追加 edit，流水补存不可变请求摘要 ─────────────

ALTER TABLE cs_review_events ADD COLUMN request_hash text;
COMMENT ON COLUMN cs_review_events.request_hash IS '原写请求归一化后的 SHA-256 摘要（迁移 1157）：用于 submit/edit 结果待确认重放时按不可变操作快照校验幂等，不受后续编辑或人员变更影响';

ALTER TABLE cs_review_events DROP CONSTRAINT cs_review_events_kind_check;
ALTER TABLE cs_review_events ADD CONSTRAINT cs_review_events_kind_check
  CHECK (kind IN ('submit', 'review', 'forward', 'reply', 'edit')) NOT VALID;

ALTER TABLE cs_review_sends DROP CONSTRAINT cs_review_sends_kind_check;
ALTER TABLE cs_review_sends ADD CONSTRAINT cs_review_sends_kind_check
  CHECK (kind IN ('submit', 'forward', 'review', 'edit')) NOT VALID;

COMMENT ON TABLE cs_reviews IS '大客户部登记的各部门差评（KF1–KF24 + 2026-12-26 三步闭环）：未闭环可由管理端修改登记与审核内容并一步闭环；已闭环后仅允许管理端修改对客回复与责任人，不删';
COMMENT ON COLUMN cs_reviews.note IS '对客回复（兼容旧评查结论，非待部门回复/待评查必填；已闭环后大客户部可修改）';
COMMENT ON COLUMN cs_review_departments.review_id IS '关联的差评编号（未闭环时可随编辑调整，闭环后锁死只读）';
