-- 回滚 862_cost_cards.sql（成本卡系统第一批）。先回滚 863；先停服务、先备份；只在回到本版以前的版本时执行。
-- 已经有成本卡或出单记录时中止：这是本版写下的记录，先导出核对再决定。岗位上加的两项权限一并去掉（记一条配置日志）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cost_cards) OR EXISTS (SELECT 1 FROM cost_card_issues) THEN
    RAISE EXCEPTION '已经有成本卡或出单记录（cost_cards / cost_card_issues），先导出核对再回滚';
  END IF;
END $$;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('cost_card', 'cost_card_issue', 'cost_card_void');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('cost_card', 'cost_card_issue', 'cost_card_void');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''cost_card''::text, ''cost_card_issue''::text, ''cost_card_void''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', position_key, jsonb_build_object('added', '[]'::jsonb, 'removed', jsonb_agg(permission), 'note', '回滚迁移 862（成本卡系统）')
FROM position_suggestions WHERE permission IN ('costcard.create', 'costcard.all') GROUP BY position_key;
DELETE FROM position_suggestions WHERE permission IN ('costcard.create', 'costcard.all');
DROP TABLE cost_card_lines;
DROP TABLE cost_cards;
DROP FUNCTION yuzu_cost_card_guard();
DROP TABLE cost_card_issues;
DELETE FROM schema_migrations WHERE version = '862_cost_cards.sql';
COMMIT;
