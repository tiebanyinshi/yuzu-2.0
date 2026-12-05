-- 8.3.61 OA 审批流程管理 2.0（店主 2026-12-05《OA审批流程管理系统开发需求文档》V1.0，docs/OA_APPROVAL_V2.md）：
--   一、审批模板（oa_approval_templates）加：
--     · zone 功能区（工单 / 维修单 / 行政 / 人事 / 财务 / 通用）；status 草稿 / 已发布 / 停用 / 已删除（active 照旧，等于「已发布」，老代码照读）；
--     · builtin 内置模板（请假、加班、出差、补卡、用章、工资条异议、报销、通用这几个：表单字段与挂接点在代码里，后台只改审批人等）；
--     · flow 自建模板的审批节点（指定人员 / 职位 / 岗位 / 发起人自选 / 本部门主管 / 上级部门主管 / 总经办，可带条件：按表单的金额、数字、选项分支）；
--       内置模板 flow 为空、照旧按 levels（levels 的「1–3 级」放宽成 0–3 级，flow 为空时至少 1 级）；
--     · icon、scope 可见部门（空 = 全员）、timeout_hours 节点超时提醒、created_by 创建人、client_key 新建的操作编号（重提拿回同一个）。
--   二、新表：oa_template_editors 被指定编辑人；oa_template_versions 版本与操作日志（只追加）；oa_template_favorites 每个人的「常用」。
--   三、审批单：oa_approvals 加 template_version（发起时的模板版本）、archived_at（归档）；节点加状态 returned（被退回）、reminded_at（超时提醒过）；
--       时间线加 return（退回到某一级）、archive（归档）。
--   四、职位字典（需求文档第七章）：oa_job_titles（类别：管理 / 服务 / 职能 / 其他，上级职位、所属部门）；员工档案加 job_title_id、grade（职级）。
--       员工信息导入覆盖：oa_staff_overwrites（批次：文件、导入人、结果、回滚）、oa_staff_overwrite_rows（每个员工改前改后，回滚用）。
--   五、新权限 oa.templateCreate（新建审批模板）的建议：人力行政部负责人、员工，总经办（各列都开）。与 src/shared/positions.ts 一致。
-- 约束、外键先 NOT VALID，837（不在事务里）再 VALIDATE。改约束都在当时的表达式上追加（写法同 824），不照旧名单重建。
-- 风险已知：只加列、加表、放宽约束、加建议权限；旧数据只补 zone / status / builtin 三列（按 active 与模板编码），不改单据。
-- 回滚：docs/rollback/836_oa_approval_v2.down.sql（先执行 837 的）。

-- ───────── 一、模板 ─────────
ALTER TABLE oa_approval_templates
  ADD COLUMN zone text NOT NULL DEFAULT 'general',
  ADD COLUMN status text NOT NULL DEFAULT 'published',
  ADD COLUMN builtin boolean NOT NULL DEFAULT false,
  ADD COLUMN icon text NOT NULL DEFAULT '',
  ADD COLUMN flow jsonb,
  ADD COLUMN scope jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN timeout_hours integer NOT NULL DEFAULT 24,
  ADD COLUMN created_by bigint,
  ADD COLUMN client_key uuid;

-- 风险已知：这时表里只有代码内置的模板（8.3.61 之前不能自建），全部补成内置、按 active 补状态、按编码补功能区；只写本迁移新加的三列，不改别的列，表只有几行
UPDATE oa_approval_templates SET builtin = true,
  status = CASE WHEN active THEN 'published' ELSE 'disabled' END,
  zone = CASE code
    WHEN 'leave' THEN 'hr' WHEN 'overtime' THEN 'hr' WHEN 'makeup' THEN 'hr' WHEN 'payslip_objection' THEN 'hr'
    WHEN 'trip' THEN 'admin' WHEN 'seal' THEN 'admin'
    WHEN 'expense' THEN 'finance'
    ELSE 'general' END;

ALTER TABLE oa_approval_templates
  ADD CONSTRAINT oa_approval_templates_zone_check CHECK (zone IN ('workorder', 'repair', 'admin', 'hr', 'finance', 'general')) NOT VALID,
  ADD CONSTRAINT oa_approval_templates_status_check CHECK (status IN ('draft', 'published', 'disabled', 'deleted')) NOT VALID,
  ADD CONSTRAINT oa_approval_templates_active_status CHECK (active = (status = 'published')) NOT VALID,
  ADD CONSTRAINT oa_approval_templates_icon_check CHECK (char_length(icon) <= 20) NOT VALID,
  ADD CONSTRAINT oa_approval_templates_flow_check CHECK (flow IS NULL OR (jsonb_typeof(flow) = 'array' AND jsonb_array_length(flow) BETWEEN 1 AND 10)) NOT VALID,
  ADD CONSTRAINT oa_approval_templates_scope_check CHECK (jsonb_typeof(scope) = 'array') NOT VALID,
  ADD CONSTRAINT oa_approval_templates_timeout_check CHECK (timeout_hours BETWEEN 1 AND 720) NOT VALID,
  ADD CONSTRAINT oa_approval_templates_has_approvers CHECK (flow IS NOT NULL OR jsonb_array_length(levels) >= 1) NOT VALID,
  ADD CONSTRAINT oa_approval_templates_created_by_fkey FOREIGN KEY (created_by) REFERENCES staff (id) NOT VALID;
-- levels：1–3 级放宽成 0–3 级（自建模板 levels 为空、用 flow；flow 为空时至少 1 级由上面那条兜底）
ALTER TABLE oa_approval_templates DROP CONSTRAINT oa_approval_templates_levels_check;
ALTER TABLE oa_approval_templates ADD CONSTRAINT oa_approval_templates_levels_check
  CHECK (jsonb_typeof(levels) = 'array' AND jsonb_array_length(levels) <= 3) NOT VALID;
-- 老代码（OA-12 的模板设置、停用报销的迁移）只改 active：状态跟着变（启用 = 已发布；停用：已发布的改停用，草稿照旧）；只改状态的 active 跟着变
CREATE FUNCTION yuzu_oa_template_status_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.active IS DISTINCT FROM OLD.active AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    NEW.status := CASE WHEN NEW.active THEN 'published' WHEN OLD.status = 'published' THEN 'disabled' ELSE OLD.status END;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.active := NEW.status = 'published';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER oa_approval_templates_status_sync BEFORE UPDATE ON oa_approval_templates FOR EACH ROW EXECUTE FUNCTION yuzu_oa_template_status_sync();
CREATE UNIQUE INDEX oa_approval_templates_client_key ON oa_approval_templates (client_key) WHERE client_key IS NOT NULL;
CREATE INDEX oa_approval_templates_created_by_idx ON oa_approval_templates (created_by) WHERE created_by IS NOT NULL;
COMMENT ON COLUMN oa_approval_templates.zone IS '功能区：workorder 工单 / repair 维修单 / admin 行政 / hr 人事 / finance 财务 / general 通用（8.3.61）';
COMMENT ON COLUMN oa_approval_templates.status IS 'draft 草稿（创建人、被指定编辑人、管理员看得到）/ published 已发布（全员可发起）/ disabled 停用 / deleted 已删除（不再显示，历史单据照旧）；active = (status = published)';
COMMENT ON COLUMN oa_approval_templates.builtin IS '内置模板：表单字段与挂接点在代码里（请假扣余额等），后台只改审批人、抄送、说明、状态';
COMMENT ON COLUMN oa_approval_templates.flow IS '自建模板的审批节点（1–10 个，可带条件）；内置模板为空、按 levels';
COMMENT ON COLUMN oa_approval_templates.scope IS '可见部门（部门键的数组），空 = 全员可见';

CREATE TABLE oa_template_editors (
  template_id  bigint NOT NULL REFERENCES oa_approval_templates (id),
  staff_id     bigint NOT NULL REFERENCES staff (id),
  granted_by   bigint NOT NULL REFERENCES staff (id),
  granted_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id, staff_id)
);
CREATE INDEX oa_template_editors_staff_idx ON oa_template_editors (staff_id);
CREATE INDEX oa_template_editors_granted_by_idx ON oa_template_editors (granted_by);
COMMENT ON TABLE oa_template_editors IS '审批模板的被指定编辑人（8.3.61）：创建人或管理员指定，只能编辑这一个模板；增删即时生效，变更记在 oa_template_versions';

CREATE TABLE oa_template_versions (
  id           bigserial PRIMARY KEY,
  template_id  bigint NOT NULL REFERENCES oa_approval_templates (id),
  version      integer NOT NULL,
  action       text NOT NULL CHECK (action IN ('create', 'edit', 'publish', 'disable', 'enable', 'delete', 'editors')),
  snapshot     jsonb NOT NULL,
  staff_id     bigint NOT NULL REFERENCES staff (id),
  note         text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX oa_template_versions_template_idx ON oa_template_versions (template_id, id);
CREATE INDEX oa_template_versions_staff_idx ON oa_template_versions (staff_id);
CREATE TRIGGER oa_template_versions_append_only BEFORE UPDATE OR DELETE ON oa_template_versions FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE oa_template_versions IS '审批模板的版本与操作日志（8.3.61，只追加）：每次新建、修改、发布、停用、启用、删除、改编辑人记一行，带当时的完整内容';

CREATE TABLE oa_template_favorites (
  staff_id     bigint NOT NULL REFERENCES staff (id),
  template_id  bigint NOT NULL REFERENCES oa_approval_templates (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_id, template_id)
);
CREATE INDEX oa_template_favorites_template_idx ON oa_template_favorites (template_id);
COMMENT ON TABLE oa_template_favorites IS '员工自己置顶的「常用」审批单（8.3.61）';

-- ───────── 三、审批单 ─────────
ALTER TABLE oa_approvals ADD COLUMN template_version integer, ADD COLUMN archived_at timestamptz;
ALTER TABLE oa_approvals ADD CONSTRAINT oa_approvals_archived_check CHECK (archived_at IS NULL OR status <> 'pending') NOT VALID;
COMMENT ON COLUMN oa_approvals.template_version IS '发起时的模板版本（8.3.61）；之前的单为空';
COMMENT ON COLUMN oa_approvals.archived_at IS '归档时间（8.3.61）：结束了的单由发起人或管全部审批单的人归档，归档后默认列表不再显示';
ALTER TABLE oa_approval_steps ADD COLUMN reminded_at timestamptz;
COMMENT ON COLUMN oa_approval_steps.reminded_at IS '超时提醒过的时间（8.3.61）：每一步只提醒一次';

DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'oa_approval_steps'::regclass AND conname = 'oa_approval_steps_status_check';
  IF expression IS NULL THEN RAISE EXCEPTION '找不到 oa_approval_steps_status_check'; END IF;
  ALTER TABLE oa_approval_steps DROP CONSTRAINT oa_approval_steps_status_check;
  EXECUTE format('ALTER TABLE oa_approval_steps ADD CONSTRAINT oa_approval_steps_status_check CHECK ((%s) OR status IN (''returned'')) NOT VALID', expression);
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'oa_approval_events'::regclass AND conname = 'oa_approval_events_kind_check';
  IF expression IS NULL THEN RAISE EXCEPTION '找不到 oa_approval_events_kind_check'; END IF;
  ALTER TABLE oa_approval_events DROP CONSTRAINT oa_approval_events_kind_check;
  EXECUTE format('ALTER TABLE oa_approval_events ADD CONSTRAINT oa_approval_events_kind_check CHECK ((%s) OR kind IN (''return'', ''archive'')) NOT VALID', expression);
END $$;
-- 退回要写原因
ALTER TABLE oa_approval_events ADD CONSTRAINT oa_approval_events_return_comment CHECK (kind <> 'return' OR char_length(comment) >= 1) NOT VALID;

-- ───────── 四、职位字典与员工信息导入覆盖 ─────────
CREATE TABLE oa_job_titles (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 20),
  category    text NOT NULL CHECK (category IN ('manage', 'service', 'function', 'other')),
  parent_id   bigint REFERENCES oa_job_titles (id),
  department  text CHECK (department IS NULL OR char_length(department) BETWEEN 1 AND 40),
  active      boolean NOT NULL DEFAULT true,
  sort        integer NOT NULL DEFAULT 0,
  version     integer NOT NULL DEFAULT 1,
  created_by  bigint NOT NULL REFERENCES staff (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE UNIQUE INDEX oa_job_titles_name_key ON oa_job_titles (name);
CREATE INDEX oa_job_titles_parent_idx ON oa_job_titles (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX oa_job_titles_created_by_idx ON oa_job_titles (created_by);
COMMENT ON TABLE oa_job_titles IS '职位字典（8.3.61，需求文档第七章）：类别 manage 管理 / service 服务 / function 职能 / other 其他；上级职位（层级）、所属部门（部门键）；
已关联员工的不能删、只能停用。审批节点可以按职位指定审批人。与「岗位权限」（staff.position，管权限）分开';

ALTER TABLE staff_profiles ADD COLUMN job_title_id bigint, ADD COLUMN grade text;
ALTER TABLE staff_profiles
  ADD CONSTRAINT staff_profiles_job_title_fkey FOREIGN KEY (job_title_id) REFERENCES oa_job_titles (id) NOT VALID,
  ADD CONSTRAINT staff_profiles_grade_check CHECK (grade IS NULL OR char_length(grade) BETWEEN 1 AND 20) NOT VALID;
CREATE INDEX staff_profiles_job_title_idx ON staff_profiles (job_title_id) WHERE job_title_id IS NOT NULL;
COMMENT ON COLUMN staff_profiles.job_title_id IS '职位（oa_job_titles，8.3.61）';
COMMENT ON COLUMN staff_profiles.grade IS '职级（8.3.61，自由填写，如 P3、主管级）';

CREATE TABLE oa_staff_overwrites (
  id              bigserial PRIMARY KEY,
  file_name       text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
  file_sha256     text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  row_count       integer NOT NULL CHECK (row_count > 0),
  result          jsonb NOT NULL,
  created_by      bigint NOT NULL REFERENCES staff (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  rolled_back_at  timestamptz,
  rolled_back_by  bigint REFERENCES staff (id),
  client_key      uuid NOT NULL UNIQUE,
  CHECK ((rolled_back_at IS NULL) = (rolled_back_by IS NULL))
);
CREATE INDEX oa_staff_overwrites_created_by_idx ON oa_staff_overwrites (created_by);
CREATE INDEX oa_staff_overwrites_rolled_back_by_idx ON oa_staff_overwrites (rolled_back_by) WHERE rolled_back_by IS NOT NULL;
COMMENT ON TABLE oa_staff_overwrites IS '员工信息导入覆盖的批次（8.3.61）：按手机号匹配已有员工、只覆盖表里非空的字段；result 记覆盖、跳过、失败的行；可整批回滚';

CREATE TABLE oa_staff_overwrite_rows (
  overwrite_id  bigint NOT NULL REFERENCES oa_staff_overwrites (id),
  staff_id      bigint NOT NULL REFERENCES staff (id),
  row_no        integer NOT NULL,
  before        jsonb NOT NULL,
  after         jsonb NOT NULL,
  PRIMARY KEY (overwrite_id, staff_id)
);
CREATE INDEX oa_staff_overwrite_rows_staff_idx ON oa_staff_overwrite_rows (staff_id);
CREATE TRIGGER oa_staff_overwrite_rows_append_only BEFORE UPDATE OR DELETE ON oa_staff_overwrite_rows FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE oa_staff_overwrite_rows IS '导入覆盖每个员工改前改后的字段（只追加）：回滚时把还等于「改后」的字段改回「改前」';

-- ───────── 「确认作废」的业务类型（Codex 安全审查 713ae22）─────────
-- 新建审批模板、员工信息导入覆盖没收到结果时，页面只按操作编号查回或确认作废，不再从本机原样重发请求内容。
-- 在当时的表达式上追加（写法同 834），不照旧名单重建。
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'op_fences'::regclass AND conname = 'op_fences_op_type_check';
  IF expression IS NULL THEN
    RAISE EXCEPTION '找不到 op_fences.op_fences_op_type_check 约束';
  END IF;
  ALTER TABLE op_fences DROP CONSTRAINT op_fences_op_type_check;
  EXECUTE format('ALTER TABLE op_fences ADD CONSTRAINT op_fences_op_type_check CHECK ((%s) OR op_type IN (''oa_template_create'', ''oa_staff_overwrite'')) NOT VALID', expression);
END $$;

-- ───────── 五、新权限的建议 ─────────
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": ["oa.templateCreate"], "removed": [], "note": "8.3.61 新建审批模板给人力行政部与总经办（迁移 836）"}'::jsonb
FROM position_catalog WHERE key IN ('hr.lead', 'hr.staff', 'gmo') ORDER BY key;
INSERT INTO position_suggestions (position_key, permission)
SELECT key, 'oa.templateCreate' FROM position_catalog WHERE key IN ('hr.lead', 'hr.staff', 'gmo')
ON CONFLICT DO NOTHING;
