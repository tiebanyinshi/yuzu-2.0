-- 回滚 1131_wallet_refund_requests.sql（退储值审批，docs/WALLET_LOTS.md 第 6 节）。先停服务、先备份；先回滚 1132 与之后本线的迁移；只在回到这一版以前的版本时执行。
-- 会丢掉：退储值申请单与每一步的记录、每日核对的记录、这两类操作编号与作废登记、财务两个岗位的「核对退储值」建议权限。
-- 退储值单、会员余额、流水都不动。还有没办完的申请单时中止：先办完、驳回或撤回，锁住的余额才会放开。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM wallet_refund_requests WHERE status IN ('submitted', 'reviewed', 'approved', 'awaiting_payment')) THEN
    RAISE EXCEPTION '还有没办完的退储值申请单，先办完、驳回或撤回再回滚';
  END IF;
END $$;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('refund_request', 'refund_check');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('refund_request', 'refund_check');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint
     WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''refund_request''::text, ''refund_check''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
DELETE FROM position_suggestions s USING position_config_log l
WHERE l.action = 'suggestions' AND l.detail->>'note' = '财务核对退储值（店主 2026-12-25，迁移 1131）'
  AND s.position_key = l.position_key AND s.permission = 'memberRefund.review';
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT DISTINCT NULL::bigint, 'suggestions', l.position_key, jsonb_build_object('added', '[]'::jsonb, 'removed', '["memberRefund.review"]'::jsonb, 'note', '回滚迁移 1131')
FROM position_config_log l WHERE l.action = 'suggestions' AND l.detail->>'note' = '财务核对退储值（店主 2026-12-25，迁移 1131）';
DROP TABLE wallet_refund_checks;
DROP TABLE wallet_refund_request_events;
DROP TABLE wallet_refund_requests;
DELETE FROM schema_migrations WHERE version = '1131_wallet_refund_requests.sql';
COMMIT;
