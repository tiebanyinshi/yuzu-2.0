-- 回滚 1189_wallet_pay_proofs.sql（亮会员码结账；先执行 1190_wallet_pay_proofs_validate.down.sql）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 先在后台把「储值付款要当场凭证」关掉。会丢掉：每笔储值付款凭什么扣的记录（扫码、刷卡还是经理授权）；扣款本身在钱包流水里，不受影响。
-- 授权用途约束：wallet_pay 还没被用过时收紧回去（照 935 的回滚）；用过的授权记录留着，约束也就不收紧。
BEGIN;
DROP TABLE IF EXISTS wallet_pay_proofs;
DO $$
DECLARE
  expression text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth_grants WHERE purpose = 'wallet_pay') THEN
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'auth_grants'::regclass AND conname = 'auth_grants_purpose_check';
    ALTER TABLE auth_grants DROP CONSTRAINT auth_grants_purpose_check;
    EXECUTE format('ALTER TABLE auth_grants ADD CONSTRAINT auth_grants_purpose_check CHECK (%s)', regexp_replace(expression, ' OR \(purpose = ''wallet_pay''::text\)', '', 'g'));
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version IN ('1190_wallet_pay_proofs_validate.sql', '1189_wallet_pay_proofs.sql');
COMMIT;
