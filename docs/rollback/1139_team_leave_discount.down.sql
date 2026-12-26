-- 回滚 1139_team_leave_discount.sql（团员结账打会员折扣，CX104）：删掉记录表，自动折扣的规则约束去掉 team_member。先回滚 1140；先停服务、先备份。
-- 已经有记录时中止、什么都不改：团员离场时照折后的收了钱，旧代码不认这份记录，最后一起结账会照原价把差的那些收到主手牌头上；
-- 已经结清的单里记过 team_member 的折扣不能删、不能改规则。
-- 要回滚的：先让这几个团一起结完账、导出留底，再由开发核对怎么处理这几条。
BEGIN;
DO $$
DECLARE expression text;
BEGIN
  IF EXISTS (SELECT 1 FROM team_leave_discounts) THEN
    RAISE EXCEPTION '已经有团员结账离场时打过会员折扣的记录，回滚前请先让这几个团一起结完账、导出留底并手动处理';
  END IF;
  IF EXISTS (SELECT 1 FROM bill_line_discounts WHERE rule = 'team_member') THEN
    RAISE EXCEPTION '已经记过团员会员折扣（team_member）的单项折扣，不能回滚 1139（单项打折记录不能删、不能改规则）';
  END IF;
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'bill_line_discounts'::regclass AND conname = 'bill_line_discounts_rule_check';
  IF expression IS NULL OR position(' OR (rule = ''team_member''::text)' IN expression) = 0 THEN
    RAISE EXCEPTION '约束里找不到 1139 追加的 team_member，请手动核对 bill_line_discounts_rule_check';
  END IF;
  ALTER TABLE bill_line_discounts DROP CONSTRAINT bill_line_discounts_rule_check;
  EXECUTE format('ALTER TABLE bill_line_discounts ADD CONSTRAINT bill_line_discounts_rule_check CHECK (%s)', replace(expression, ' OR (rule = ''team_member''::text)', ''));
END $$;
DROP TABLE team_leave_discounts;
COMMENT ON COLUMN bill_line_discounts.rule IS '8.2.8：系统按规则打的自动折扣（档 auto）是哪条规则：included_meal 含餐、buffet 自助、first_cup 首杯赠（8.2.19，945 起不再记）、round_off 手牌结账自动抹零（迁移 854）、play_pass 随门票结的娱乐与新生乐园门票（迁移 878）、group_package 团队套餐内用掉的明细（迁移 876）、water_gift 水吧赠饮、massage_gift 按摩礼遇减掉的门票（迁移 945）；人工打的为空';
DELETE FROM schema_migrations WHERE version = '1139_team_leave_discount.sql';
COMMIT;
