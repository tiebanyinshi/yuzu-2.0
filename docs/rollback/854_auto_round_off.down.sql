-- 回滚 854_auto_round_off.sql（门店需求 1205-18 自动抹零）：先回滚 855。已经有自动抹零的折扣记录（单项打折只能撤下、不能删）时中止，不猜着改数据；
-- 服务费那一行用的是已有的 charge_kind，不用撤。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM bill_line_discounts WHERE rule = 'round_off') THEN
    RAISE EXCEPTION '已经有自动抹零的折扣记录，不能回滚 854（单项打折记录不能删、不能改规则）';
  END IF;
END $$;
ALTER TABLE bill_line_discounts DROP CONSTRAINT bill_line_discounts_rule_check;
ALTER TABLE bill_line_discounts ADD CONSTRAINT bill_line_discounts_rule_check CHECK (rule IN ('included_meal', 'buffet', 'first_cup'));
COMMENT ON COLUMN bill_line_discounts.rule IS '8.2.8：系统按规则打的自动折扣（档 auto）是哪条规则：included_meal 含餐、buffet 自助、first_cup 首杯赠；人工打的为空';
DELETE FROM schema_migrations WHERE version = '854_auto_round_off.sql';
