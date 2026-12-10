-- 回滚 664_supplier_profile.sql：去掉供应商档案的入库资料与结算资料几列（连同 CHECK 与信用代码的唯一索引）。
-- 这几列里填过的内容会丢：回滚前要留的先导出供应商档案。
DROP INDEX IF EXISTS suppliers_credit_code_uq;
ALTER TABLE suppliers
  DROP CONSTRAINT IF EXISTS suppliers_entity_type_check,
  DROP CONSTRAINT IF EXISTS suppliers_credit_code_check,
  DROP CONSTRAINT IF EXISTS suppliers_supply_mode_check,
  DROP CONSTRAINT IF EXISTS suppliers_pay_terms_check,
  DROP CONSTRAINT IF EXISTS suppliers_payment_days_check,
  DROP CONSTRAINT IF EXISTS suppliers_currency_check,
  DROP CONSTRAINT IF EXISTS suppliers_profile_length_check;
ALTER TABLE suppliers
  DROP COLUMN entity_type,
  DROP COLUMN credit_code,
  DROP COLUMN categories,
  DROP COLUMN stores,
  DROP COLUMN supply_mode,
  DROP COLUMN main_goods,
  DROP COLUMN email,
  DROP COLUMN address,
  DROP COLUMN buyer,
  DROP COLUMN attachment_url,
  DROP COLUMN pay_terms,
  DROP COLUMN payment_days,
  DROP COLUMN currency,
  DROP COLUMN invoice_types,
  DROP COLUMN settlement_note;
DELETE FROM schema_migrations WHERE version = '664_supplier_profile.sql';
