-- 回滚 1094_device_config_op.sql：把 device_config 从「操作编号」「确认作废」的类型约束里去掉（已经有这一类的记录时中止，先确认能删再手动处理），
-- devices.options 的注释写回 481 的原文。先回滚 1095。已登记的 MAC 留在 devices.options 里，旧版本不读。
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM idempotency_keys WHERE op_type = 'device_config') OR EXISTS (SELECT 1 FROM op_fences WHERE op_type = 'device_config') THEN
    RAISE EXCEPTION '已经有出单机配置表导入的操作编号或确认作废记录，回滚前请先确认';
  END IF;
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    expression := replace(expression, ' OR (op_type = ''device_config''::text)', '');
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s) NOT VALID', t, t || '_op_type_check', expression);
  END LOOP;
END $$;
COMMENT ON COLUMN devices.options IS '纸宽、标签语言与尺寸（打印机、标签机）';
DELETE FROM schema_migrations WHERE version = '1094_device_config_op.sql';
