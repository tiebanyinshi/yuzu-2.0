-- 回滚 836_oa_approval_v2.sql（8.3.64 OA 审批流程管理 2.0；先执行 837_oa_approval_v2_validate.down.sql）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：自建的审批模板（及其版本日志、编辑人、常用）——已用自建模板发起过的单据还在、但模板没了，所以有这样的单据时中止；
-- 职位字典、员工的职位与职级、导入覆盖的批次记录（员工被覆盖改过的姓名、工号等保持现状）；退回、归档的记录；「新建审批模板」的建议权限。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM oa_approvals a JOIN oa_approval_templates t ON t.id = a.template_id WHERE NOT t.builtin) THEN
    RAISE EXCEPTION '已有用自建模板发起的审批单，不能回滚到没有自建模板的版本';
  END IF;
  IF EXISTS (SELECT 1 FROM oa_approval_steps WHERE status = 'returned') OR EXISTS (SELECT 1 FROM oa_approval_events WHERE kind IN ('return', 'archive')) THEN
    RAISE EXCEPTION '已有退回或归档的审批记录，不能回滚';
  END IF;
END $$;
-- 「确认作废」登记里这两种类型的行与约束里追加的那一段（只追加的表，删之前先停触发器；op_fences 没有延迟检查的外键）
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('oa_template_create', 'oa_staff_overwrite');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'op_fences'::regclass AND conname = 'op_fences_op_type_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (op_type = ANY (ARRAY[''oa_template_create''::text, ''oa_staff_overwrite''::text]))', '');
    ALTER TABLE op_fences DROP CONSTRAINT op_fences_op_type_check;
    EXECUTE format('ALTER TABLE op_fences ADD CONSTRAINT op_fences_op_type_check CHECK (%s)', expression);
  END IF;
END $$;
DELETE FROM position_suggestions WHERE permission = 'oa.templateCreate';
DROP TABLE oa_staff_overwrite_rows;
DROP TABLE oa_staff_overwrites;
ALTER TABLE staff_profiles DROP COLUMN job_title_id, DROP COLUMN grade;
DROP TABLE oa_job_titles;
ALTER TABLE oa_approval_events DROP CONSTRAINT oa_approval_events_return_comment;
ALTER TABLE oa_approval_events DROP CONSTRAINT oa_approval_events_kind_check;
ALTER TABLE oa_approval_events ADD CONSTRAINT oa_approval_events_kind_check CHECK (kind IN ('submit', 'approve', 'reject', 'transfer', 'withdraw', 'comment', 'urge'));
ALTER TABLE oa_approval_steps DROP CONSTRAINT oa_approval_steps_status_check;
ALTER TABLE oa_approval_steps ADD CONSTRAINT oa_approval_steps_status_check CHECK (status IN ('waiting', 'pending', 'approved', 'rejected', 'transferred', 'cancelled'));
ALTER TABLE oa_approval_steps DROP COLUMN reminded_at;
ALTER TABLE oa_approvals DROP CONSTRAINT oa_approvals_archived_check;
ALTER TABLE oa_approvals DROP COLUMN template_version, DROP COLUMN archived_at;
DROP TABLE oa_template_favorites;
DROP TABLE oa_template_versions;
DROP TABLE oa_template_editors;
DELETE FROM oa_approval_templates WHERE NOT builtin;
ALTER TABLE oa_approval_templates DROP CONSTRAINT oa_approval_templates_levels_check;
ALTER TABLE oa_approval_templates ADD CONSTRAINT oa_approval_templates_levels_check CHECK (jsonb_typeof(levels) = 'array' AND jsonb_array_length(levels) BETWEEN 1 AND 3);
DROP TRIGGER IF EXISTS oa_approval_templates_status_sync ON oa_approval_templates;
DROP FUNCTION IF EXISTS yuzu_oa_template_status_sync();
DROP INDEX IF EXISTS oa_approval_templates_client_key;
ALTER TABLE oa_approval_templates DROP COLUMN zone, DROP COLUMN status, DROP COLUMN builtin, DROP COLUMN icon, DROP COLUMN flow, DROP COLUMN scope,
  DROP COLUMN timeout_hours, DROP COLUMN created_by, DROP COLUMN client_key;
DELETE FROM schema_migrations WHERE version IN ('836_oa_approval_v2.sql', '837_oa_approval_v2_validate.sql');
COMMIT;
