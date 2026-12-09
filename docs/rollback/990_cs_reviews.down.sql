-- 回滚 990_cs_reviews.sql（CRM「客服」板块 · 差评评查，docs/CS_REVIEWS.md）。先回滚 991；先停服务、先备份；只在回到本版以前的版本时执行。
-- 已经有差评（演示数据以外的）或有账号用了客服部的岗位时中止：差评是本版写下的记录，先导出核对；账号先在「员工账号」里换到别的岗位。
-- 会丢掉：演示差评、差评的站内通知、客服部这个部门（有子部门时不删部门）与两个岗位、几行建议权限（记一条配置日志）。
-- 迁移时改名加了「（自建）」的部门不改回（名字在组织架构里改）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cs_reviews WHERE NOT synthetic) THEN
    RAISE EXCEPTION '已经有差评记录（cs_reviews），先导出核对再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM staff WHERE position IN ('cs.lead', 'cs.staff')) THEN
    RAISE EXCEPTION '有账号用了客服部的岗位，先改掉再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM position_config_log WHERE position_key IN ('cs.lead', 'cs.staff')) THEN
    RAISE EXCEPTION '客服部岗位的建议权限改过（有变更记录），不能整个删掉';
  END IF;
END $$;
DROP TABLE cs_review_events;
DROP TABLE cs_review_recipients;
DROP TABLE cs_review_send_items;
DROP TABLE cs_review_sends;
DROP TABLE cs_reviews;
DROP FUNCTION yuzu_cs_review_guard();
DROP FUNCTION yuzu_cs_review_recipient_guard();
DROP FUNCTION yuzu_cs_review_append_only();
DELETE FROM oa_notifications WHERE kind = 'cs_review';
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'oa_notifications'::regclass AND conname = 'oa_notifications_kind_check';
  IF expression IS NOT NULL THEN
    expression := replace(expression, ' OR (kind = ''cs_review''::text)', '');
    expression := replace(expression, ' OR (kind = ANY (ARRAY[''cs_review''::text]))', '');
    ALTER TABLE oa_notifications DROP CONSTRAINT oa_notifications_kind_check;
    EXECUTE format('ALTER TABLE oa_notifications ADD CONSTRAINT oa_notifications_kind_check CHECK (%s)', expression);
  END IF;
END $$;
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', position_key, jsonb_build_object('added', '[]'::jsonb, 'removed', jsonb_agg(permission), 'note', '回滚迁移 990（差评评查）')
FROM position_suggestions WHERE permission = 'csReview.manage' AND position_key NOT IN ('cs.lead', 'cs.staff') GROUP BY position_key;
DELETE FROM position_suggestions WHERE permission = 'csReview.manage' OR position_key IN ('cs.lead', 'cs.staff');
DELETE FROM position_catalog WHERE key IN ('cs.lead', 'cs.staff');
DELETE FROM org_departments WHERE key = 'cs' AND NOT EXISTS (SELECT 1 FROM org_departments c WHERE c.parent_key = 'cs');
DELETE FROM schema_migrations WHERE version = '990_cs_reviews.sql';
COMMIT;
