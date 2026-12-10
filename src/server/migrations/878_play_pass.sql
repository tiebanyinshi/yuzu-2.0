-- 6 小时浴票 + 畅玩券（店主 2026-12-10，WQ1–WQ18，docs/PLAY_PASS.md）：
--   · 票种时长加 6 小时（hours = 6）：一定含畅玩券、一定参与按实际定票种（auto_pick）、价大于 0；与 24 小时票一样两档存同一个价、同一个含几餐。
--     不超过 6 小时（加跳档宽限）的那一张才用得上，超过的换成 12 / 24 小时的票（@shared/ticket-pick）。
--   · bill_lines.charge_kind 加 leisure_extra：结账时记的「随票娱乐费」（这张票没有畅玩券、娱乐费不到券价时另收），与随票餐费一样随结账挂、反结账作废。
--   · bill_line_discounts.rule 加 play_pass：休闲娱乐的费用与新生乐园门票「随门票结」——那一行记原价、同一笔里自动折成 0，结账时按每张票有没有畅玩券定另收什么。
-- 三条 CHECK 都在当时的约束上追加（读出原表达式再 OR，同 854、867），先 NOT VALID，879 再校验。只改约束，不加列、不改数据，不加操作编号类型。
-- 这三条约束最后由 867–870 改过，所以排在它们之后（迁移号 878，见 docs/ROADMAP.md 第 7 节）。
-- 回滚：先 docs/rollback/879_play_pass_validate.down.sql，再 docs/rollback/878_play_pass.down.sql。
DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'ticket_types'::regclass AND conname = 'ticket_types_hours_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 ticket_types_hours_check 约束不存在'; END IF;
  IF position('hours = 6' IN expression) = 0 THEN
    ALTER TABLE ticket_types DROP CONSTRAINT ticket_types_hours_check;
    EXECUTE format(
      'ALTER TABLE ticket_types ADD CONSTRAINT ticket_types_hours_check CHECK ((%s) OR (hours = 6 AND window_start IS NULL AND window_end IS NULL'
      ' AND price_12h = price_24h AND meals_12h = meals_24h AND price_12h > 0 AND auto_pick)) NOT VALID',
      expression);
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'bill_lines'::regclass AND conname = 'bill_lines_charge_kind_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 bill_lines_charge_kind_check 约束不存在'; END IF;
  IF position('''leisure_extra''' IN expression) = 0 THEN
    ALTER TABLE bill_lines DROP CONSTRAINT bill_lines_charge_kind_check;
    EXECUTE format('ALTER TABLE bill_lines ADD CONSTRAINT bill_lines_charge_kind_check CHECK ((%s) OR charge_kind = ''leisure_extra'') NOT VALID', expression);
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'bill_line_discounts'::regclass AND conname = 'bill_line_discounts_rule_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 bill_line_discounts_rule_check 约束不存在'; END IF;
  IF position('''play_pass''' IN expression) = 0 THEN
    ALTER TABLE bill_line_discounts DROP CONSTRAINT bill_line_discounts_rule_check;
    EXECUTE format('ALTER TABLE bill_line_discounts ADD CONSTRAINT bill_line_discounts_rule_check CHECK ((%s) OR rule = ''play_pass'') NOT VALID', expression);
  END IF;
END $$;
COMMENT ON COLUMN ticket_types.hours IS '店主 2026-12-07：时长 12 / 24 小时（只一个价、一个含几餐，照 ticketTiers 存进两档列：24 小时票两档一样，12 小时票的 24 小时档是两张的价与餐数）；2026-12-10 加 6 小时（一定含畅玩券、参与按实际定票种，两档一样）；空 = 升级前的两档票种或时段票';
COMMENT ON COLUMN bill_line_discounts.rule IS '8.2.8：系统按规则打的自动折扣（档 auto）是哪条规则：included_meal 含餐、buffet 自助、first_cup 首杯赠、round_off 手牌结账自动抹零（迁移 854）、play_pass 随门票结的娱乐与新生乐园门票（迁移 878）；人工打的为空';
