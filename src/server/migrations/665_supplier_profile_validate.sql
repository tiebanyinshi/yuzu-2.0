-- yuzu:no-transaction
-- 664_supplier_profile.sql 的 CHECK 校验：已有的行这几列都是默认值（空字符串、CNY、空账期），校验不会失败。
-- 风险已知：只核对 CHECK。
-- 回滚：docs/rollback/665_supplier_profile_validate.down.sql。

ALTER TABLE suppliers VALIDATE CONSTRAINT suppliers_entity_type_check;
ALTER TABLE suppliers VALIDATE CONSTRAINT suppliers_credit_code_check;
ALTER TABLE suppliers VALIDATE CONSTRAINT suppliers_supply_mode_check;
ALTER TABLE suppliers VALIDATE CONSTRAINT suppliers_pay_terms_check;
ALTER TABLE suppliers VALIDATE CONSTRAINT suppliers_payment_days_check;
ALTER TABLE suppliers VALIDATE CONSTRAINT suppliers_currency_check;
ALTER TABLE suppliers VALIDATE CONSTRAINT suppliers_profile_length_check;
