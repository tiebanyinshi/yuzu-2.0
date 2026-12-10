-- 回滚 886_cost_card_quick.sql（成本卡第三次开发：按部门看卡、修改卡、快捷成本卡）。先回滚 887；先停服务、先备份；只在回到本版以前的版本时执行。
-- 已经有快捷成本卡或修改出来的卡时中止：这是本版写下的记录，先导出核对再决定。
-- cost_cards 的部门列直接去掉（按建卡人岗位补的快照，回到上一版按板块看卡）；保护触发器换回 880 那一版。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cost_card_quicks) OR EXISTS (SELECT 1 FROM cost_cards WHERE revises_id IS NOT NULL) THEN
    RAISE EXCEPTION '已经有快捷成本卡或修改出来的成本卡，先导出核对再回滚';
  END IF;
END $$;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('cost_card_revise', 'cost_card_quick');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('cost_card_revise', 'cost_card_quick');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''cost_card_revise''::text, ''cost_card_quick''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;

DROP TABLE cost_card_quicks;
DROP FUNCTION yuzu_cost_card_quick_guard();

CREATE OR REPLACE FUNCTION yuzu_cost_card_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '成本卡不能删除' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.voided_at IS NOT NULL OR OLD.issue_id IS NOT NULL
     OR (NEW.id, NEW.store_id, NEW.card_no, NEW.board, NEW.name, NEW.item_id, NEW.source_recipe_id, NEW.made_by_staff_id, NEW.made_by_name, NEW.note,
         NEW.business_date, NEW.base_total_cents, NEW.cost_incomplete, NEW.client_key, NEW.request_hash, NEW.created_by, NEW.created_at)
        IS DISTINCT FROM
        (OLD.id, OLD.store_id, OLD.card_no, OLD.board, OLD.name, OLD.item_id, OLD.source_recipe_id, OLD.made_by_staff_id, OLD.made_by_name, OLD.note,
         OLD.business_date, OLD.base_total_cents, OLD.cost_incomplete, OLD.client_key, OLD.request_hash, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '成本卡只能出单一次或作废一次，别的不能改' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
ALTER TABLE cost_cards DROP COLUMN revised_at, DROP COLUMN revised_by, DROP COLUMN revises_id, DROP COLUMN dept;
DELETE FROM schema_migrations WHERE version = '886_cost_card_quick.sql';
COMMIT;
