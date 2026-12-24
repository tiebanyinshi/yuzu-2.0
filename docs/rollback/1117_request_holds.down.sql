-- 回滚 1117_request_holds.sql（申购留货与免审批，docs/DEPT_ASSETS.md 第 7 节）。先停服务、先备份；先回滚 1118 与之后本线的迁移；只在回到这一版以前的版本时执行。
-- 会丢掉：每一行申购留了多少货与变动记录、单样的免审批天数、需求单走哪条路与超量原因、「申购（超量）」的审批单与审批规则。
-- 库存结存、单据、流水、需求单本身都不动：不用审批就通过的单保持已通过；还在等总经办批的先处理完，否则这里中止。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM purchase_requests WHERE review_route = 'gmo' AND status = 'submitted') THEN
    RAISE EXCEPTION '还有申购在等总经办批，先批完或撤回再回滚';
  END IF;
END $$;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type = 'request_hold';
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type = 'request_hold';
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE approval_actions DISABLE TRIGGER approval_actions_append_only;
DELETE FROM approval_actions WHERE request_id IN (SELECT id FROM approval_requests WHERE doc_kind = 'purchase_request');
ALTER TABLE approval_actions ENABLE TRIGGER approval_actions_append_only;
DELETE FROM approval_requests WHERE doc_kind = 'purchase_request';
DELETE FROM approval_rules WHERE doc_type = 'request_over';
DO $$
DECLARE
  c record;
  expression text;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('approval_rules', 'approval_rules_doc_type_check', ' OR (doc_type = ''request_over''::text)'),
    ('approval_requests', 'approval_requests_doc_type_check', ' OR (doc_type = ''request_over''::text)'),
    ('approval_requests', 'approval_requests_doc_kind_check', ' OR (doc_kind = ''purchase_request''::text)'),
    ('idempotency_keys', 'idempotency_keys_op_type_check', ' OR (op_type = ''request_hold''::text)'),
    ('op_fences', 'op_fences_op_type_check', ' OR (op_type = ''request_hold''::text)')
  ) AS v (tbl, con, piece) LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = c.tbl::regclass AND conname = c.con;
    IF expression IS NOT NULL THEN
      expression := replace(expression, c.piece, '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', c.tbl, c.con);
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', c.tbl, c.con, expression);
    END IF;
  END LOOP;
END $$;
ALTER TABLE materials DROP COLUMN request_free_days;
ALTER TABLE purchase_requests DROP COLUMN over_reason;
ALTER TABLE purchase_requests DROP COLUMN route_note;
ALTER TABLE purchase_requests DROP COLUMN review_route;
DROP TABLE request_hold_events;
DROP TABLE request_holds;
DELETE FROM schema_migrations WHERE version = '1117_request_holds.sql';
COMMIT;
