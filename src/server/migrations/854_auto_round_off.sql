-- 门店需求 1205-18「后台加抹零配置，开启后所有账单自动抹零」（与 1205-00 手牌结账服务费同一批）：
--   · 手牌结账的自动抹零记成那一行的自动折扣（单项打折表 bill_line_discounts，档 auto、没有授权人），规则加 round_off；
--     在当时的规则约束表达式上追加（先 NOT VALID，855 单独校验），不照旧名单重建；
--   · 服务费那一行用已有的 bill_lines.charge_kind = 'service_fee'（迁移 311 / 560 已允许），不用改表。
-- 风险已知：只放宽一条约束、改一条列注释，不改已有数据。回滚：先 docs/rollback/855_auto_round_off_validate.down.sql，再 docs/rollback/854_auto_round_off.down.sql。

DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression
  FROM pg_constraint WHERE conrelid = 'bill_line_discounts'::regclass AND conname = 'bill_line_discounts_rule_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原自动折扣规则约束不存在'; END IF;
  ALTER TABLE bill_line_discounts DROP CONSTRAINT bill_line_discounts_rule_check;
  EXECUTE format('ALTER TABLE bill_line_discounts ADD CONSTRAINT bill_line_discounts_rule_check CHECK ((%s) OR rule = ''round_off'') NOT VALID', expression);
END $$;
COMMENT ON COLUMN bill_line_discounts.rule IS '8.2.8：系统按规则打的自动折扣（档 auto）是哪条规则：included_meal 含餐、buffet 自助、first_cup 首杯赠、round_off 手牌结账自动抹零（迁移 854）；人工打的为空';
