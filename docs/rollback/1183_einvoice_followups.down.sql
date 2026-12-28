-- 先停用依赖新表的代码。有补查记录时保留表和版本，避免丢失旧申请号与财务提醒。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM einvoice_followups) THEN
    RAISE EXCEPTION '已有旧发票补查记录，保留追踪表和迁移登记，只回退应用代码';
  END IF;
END $$;
DROP TABLE einvoice_followups;
DELETE FROM schema_migrations WHERE version = '1183_einvoice_followups.sql';
