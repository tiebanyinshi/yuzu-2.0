-- ERP 供应链模块优化需求 10（店主 2026-12-10 给了《供应商入库信息表模版》，设计见 docs/ERP_SUPPLY_1209.md 第 7 节）：
-- 供应商档案加模版里的「入库资料」与「结算资料」几列，导入与档案对话框读写同一份。
--   · 入库资料：主体类型、统一社会信用代码（同一个代码只能有一家，空着不算）、供货品类、适用门店、供货方式、主供商品或服务、
--     联系邮箱、所在地及地址、我方采购负责人、资质附件链接；
--   · 结算资料：结算方式（模版的预付 / 货到付款 / 月结 / 其他；记账用的挂账 / 现付照旧是 settlement）、账期天数、币种、
--     可开票类型、结算备注。收款户名、开户行、账号照旧是原来的三列，照旧要另一人复核（151）。
-- 都是带常量默认值（或可空）的新列，CHECK 先 NOT VALID，665 再 VALIDATE；唯一索引只管填了的信用代码（现有的行都是空的）。
-- 风险已知：只加列与一个部分唯一索引，不改现有数据；旧版本的代码不读这几列。
-- 回滚：先 docs/rollback/665_supplier_profile_validate.down.sql，再 docs/rollback/664_supplier_profile.down.sql。

ALTER TABLE suppliers
  ADD COLUMN entity_type text NOT NULL DEFAULT '',
  ADD COLUMN credit_code text NOT NULL DEFAULT '',
  ADD COLUMN categories text NOT NULL DEFAULT '',
  ADD COLUMN stores text NOT NULL DEFAULT '',
  ADD COLUMN supply_mode text NOT NULL DEFAULT '',
  ADD COLUMN main_goods text NOT NULL DEFAULT '',
  ADD COLUMN email text NOT NULL DEFAULT '',
  ADD COLUMN address text NOT NULL DEFAULT '',
  ADD COLUMN buyer text NOT NULL DEFAULT '',
  ADD COLUMN attachment_url text NOT NULL DEFAULT '',
  ADD COLUMN pay_terms text NOT NULL DEFAULT '',
  ADD COLUMN payment_days integer,
  ADD COLUMN currency text NOT NULL DEFAULT 'CNY',
  ADD COLUMN invoice_types text NOT NULL DEFAULT '',
  ADD COLUMN settlement_note text NOT NULL DEFAULT '';

ALTER TABLE suppliers ADD CONSTRAINT suppliers_entity_type_check CHECK (entity_type IN ('', 'domestic', 'individual', 'overseas', 'person', 'other')) NOT VALID;
ALTER TABLE suppliers ADD CONSTRAINT suppliers_credit_code_check CHECK (credit_code = '' OR credit_code ~ '^[0-9A-HJ-NPQRTUWXY]{18}$') NOT VALID;
ALTER TABLE suppliers ADD CONSTRAINT suppliers_supply_mode_check CHECK (supply_mode IN ('', 'stock', 'custom', 'both', 'service', 'other')) NOT VALID;
ALTER TABLE suppliers ADD CONSTRAINT suppliers_pay_terms_check CHECK (pay_terms IN ('', 'prepay', 'cod', 'monthly', 'other')) NOT VALID;
ALTER TABLE suppliers ADD CONSTRAINT suppliers_payment_days_check CHECK (payment_days IS NULL OR payment_days BETWEEN 0 AND 365) NOT VALID;
ALTER TABLE suppliers ADD CONSTRAINT suppliers_currency_check CHECK (currency ~ '^[A-Z]{3}$') NOT VALID;
ALTER TABLE suppliers ADD CONSTRAINT suppliers_profile_length_check CHECK (
  char_length(categories) <= 100 AND char_length(stores) <= 100 AND char_length(main_goods) <= 100 AND char_length(email) <= 100
  AND char_length(address) <= 100 AND char_length(buyer) <= 20 AND char_length(attachment_url) <= 500
  AND char_length(invoice_types) <= 40 AND char_length(settlement_note) <= 200
) NOT VALID;

CREATE UNIQUE INDEX suppliers_credit_code_uq ON suppliers (credit_code) WHERE credit_code <> '';

COMMENT ON COLUMN suppliers.entity_type IS '主体类型（供应商入库模版）：domestic = 境内企业，individual = 个体工商户，overseas = 境外企业，person = 个人，other = 其他；空 = 没填（升级前建的）';
COMMENT ON COLUMN suppliers.credit_code IS '统一社会信用代码（18 位，大写）：填了的同一个代码只能有一家（导入按它认已有的供应商）；空 = 没填（境外企业可以不填，个人不填）';
COMMENT ON COLUMN suppliers.categories IS '供货品类（供应商入库模版）：多个用顿号分隔，按 ERP 物资品类写；最多 100 个字';
COMMENT ON COLUMN suppliers.stores IS '适用门店（供应商入库模版）：多个用顿号分隔，如 宝安店；最多 100 个字';
COMMENT ON COLUMN suppliers.supply_mode IS '供货方式：stock = 现货，custom = 定制，both = 现货及定制，service = 服务，other = 其他；空 = 没填';
COMMENT ON COLUMN suppliers.main_goods IS '主供商品或服务（如 布草、定制工服）；最多 100 个字';
COMMENT ON COLUMN suppliers.email IS '联系邮箱（业务邮箱）';
COMMENT ON COLUMN suppliers.address IS '所在地及地址（国家或地区、省市、地址）；最多 100 个字';
COMMENT ON COLUMN suppliers.buyer IS '我方采购负责人（对接采购或供应链 BP 的名字，文字）；最多 20 个字';
COMMENT ON COLUMN suppliers.attachment_url IS '资质附件链接（营业执照、准入资质等内部可访问的链接，http / https）；登记证照照旧在 supplier_licenses';
COMMENT ON COLUMN suppliers.pay_terms IS '结算方式（合同上的说法）：prepay = 预付，cod = 货到付款，monthly = 月结，other = 其他；空 = 没填。记账照旧看 settlement（挂账 / 现付）';
COMMENT ON COLUMN suppliers.payment_days IS '账期（天，合同约定，0–365）；空 = 没有账期或没填';
COMMENT ON COLUMN suppliers.currency IS '结算币种（三位大写币种代码，如 CNY、USD）；金额照旧都按人民币分记，这一列只是登记';
COMMENT ON COLUMN suppliers.invoice_types IS '可开票类型（如 增值税专用发票、普通发票）；最多 40 个字';
COMMENT ON COLUMN suppliers.settlement_note IS '结算资料的备注（账期起算点等）；最多 200 个字';
