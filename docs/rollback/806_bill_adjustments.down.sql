-- 回滚 806_bill_adjustments.sql（8.3.30 整单调整；先执行 807_bill_adjustments_validate.down.sql，单独执行这一份也一并撤掉 807）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 会丢掉：还没结账的整单调整（回滚后收银台要重新打折、重新授权）与它们的「确认作废」登记；已结账的那一笔「优惠」在结账单里照旧留着，授权记录也留着。
-- 已结账的整单调整（8.3.33 补，测试会话在 PR #167 报的 P1）：8.3.29 的自检第 ⑧ 项与日结只认「结账时核销」的授权
-- （用在哪一笔 = checkout:结账单的操作编号、申请人 = 结账的收银员），整单调整的授权是记调整时核销的（adjustment:调整的操作编号、申请人 = 记调整的人），
-- 表删了以后旧版对不上（同一个人记、结也一样）。所以删表之前：
--   ① 库里有整单调整时，每一条连同它的授权原来的申请人、用在哪一笔抄进留存表 rollback_806_bill_adjustments（回滚后保留、不删；库里没有整单调整就不建这张表）；
--   ② 只改「已结账」那几条的授权：用在哪一笔改成 checkout:结账单的操作编号、申请人改成结账的收银员；授权人、金额、用途、核销时间都不动，
--      原来的申请人与用在哪一笔在留存表的 grant_requested_by、grant_used_ref 里。授权记录本来改不了，这里临时关掉它的保护触发器、改完再打开。
-- 再升级到 8.3.30 以后：改过的授权就是「结账时核销」的写法，新版自检照样对得上。
BEGIN;
DO $$
BEGIN
  -- 分两句：同一句里的子查询在表不在时也会报错
  IF to_regclass('visit_bill_adjustments') IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM visit_bill_adjustments) THEN
    RETURN;
  END IF;
  IF to_regclass('rollback_806_bill_adjustments') IS NULL THEN
    CREATE TABLE rollback_806_bill_adjustments AS
      SELECT a.*, g.requested_by AS grant_requested_by, g.used_ref AS grant_used_ref, a.status = 'applied' AS grant_rewritten, now() AS archived_at
      FROM visit_bill_adjustments a JOIN auth_grants g ON g.id = a.grant_id
      WITH NO DATA;
    COMMENT ON TABLE rollback_806_bill_adjustments IS '回滚 806（8.3.30 整单调整）时留下的整单调整与授权原貌：回到 8.3.29 以后保留作证据，旧版不读；金额单位分';
    COMMENT ON COLUMN rollback_806_bill_adjustments.grant_requested_by IS '授权原来的申请人（记调整的人）';
    COMMENT ON COLUMN rollback_806_bill_adjustments.grant_used_ref IS '授权原来用在哪一笔（adjustment:调整的操作编号）';
    COMMENT ON COLUMN rollback_806_bill_adjustments.grant_rewritten IS '回滚时改过这条的授权（已结账的：用在哪一笔改成 checkout:结账单的操作编号、申请人改成结账的收银员）';
    COMMENT ON COLUMN rollback_806_bill_adjustments.archived_at IS '抄进来的时间';
  END IF;
  INSERT INTO rollback_806_bill_adjustments
    SELECT a.*, g.requested_by, g.used_ref, a.status = 'applied', now()
    FROM visit_bill_adjustments a JOIN auth_grants g ON g.id = a.grant_id
    WHERE NOT EXISTS (SELECT 1 FROM rollback_806_bill_adjustments r WHERE r.client_key = a.client_key);
  ALTER TABLE auth_grants DISABLE TRIGGER auth_grants_guard;
  UPDATE auth_grants g SET used_ref = 'checkout:' || c.client_key, requested_by = c.operator_id
    FROM visit_bill_adjustments a JOIN checkouts c ON c.id = a.checkout_id
   WHERE a.status = 'applied' AND g.id = a.grant_id;
  ALTER TABLE auth_grants ENABLE TRIGGER auth_grants_guard;
END $$;
DROP TABLE IF EXISTS visit_bill_adjustments;
DROP FUNCTION IF EXISTS yuzu_bill_adjustment_guard();
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('bill_adjustment', 'bill_adjustment_revoke');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('bill_adjustment', 'bill_adjustment_revoke');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''bill_adjustment''::text, ''bill_adjustment_revoke''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
DELETE FROM schema_migrations WHERE version IN ('806_bill_adjustments.sql', '807_bill_adjustments_validate.sql');
COMMIT;
