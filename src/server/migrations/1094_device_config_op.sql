-- 出单机配置表导入（店主 2026-12-19，#874、#977，docs/HARDWARE.md 第 4.2 节）带操作编号：
-- 「操作编号」与「确认作废」的业务类型在当时的约束上追加 device_config（不照旧名单重建，写法同 960）；约束先 NOT VALID，1095 再校验。
-- 为什么另立一类：登记设备（device_create）的编号记在新建的那台设备上，配置表常常只更新、一台都不新建，没有设备可挂，改记 idempotency_keys。
-- devices.options 多记一项网卡 MAC（mac），只补注释，不动表结构与已有的行。
-- 风险已知：只放宽两条 CHECK，不改数据。回滚：先 docs/rollback/1095_device_config_op_validate.down.sql，再 docs/rollback/1094_device_config_op.down.sql。
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression
      FROM pg_constraint
     WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NULL THEN
      RAISE EXCEPTION '找不到 %.%_op_type_check 约束', t, t;
    END IF;
    IF position('''device_config''' IN expression) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''device_config'')) NOT VALID', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;
COMMENT ON COLUMN devices.options IS '纸宽、标签语言与尺寸、网卡 MAC（mac，AA-BB-CC-DD-EE-FF）、登记资料（registry）、删除标记（archived）';
