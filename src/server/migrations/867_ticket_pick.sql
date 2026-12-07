-- 《1206 需求》第四批（店主 2026-12-06，1206-06 / 07 / 08，RE06–RE08，docs/TICKET_PICK.md）：结账时按实际定票种。
--   · ticket_types.auto_pick：参与「按实际定票种」——结账时在勾了的在用票种里，按实际吃了哪几餐、在店多久、进出时间取应收最少的那一种。
--     默认不参与（升级后照旧按入场选的票种算），店主在「价目与套餐 → 门票」勾，或点「按新规则设置」勾上；免票勾了也不参与。
--   · meal_entries.kind 加 ticket（随门票结）：入口登记这一餐，那一行记原价、同一笔里自动折成 0，结账时按定出来的票含不含，
--     不含的另收（记成「随票餐费」一行）。升级前已按 included / paid 登记过的来访照旧（这一次来访不参与自动判定）。
--   · bill_lines.charge_kind 加 meal_extra：结账时记的「随票餐费」，与服务费一样随结账挂、反结账作废。
--   · checkout_bills.ticket_detail：结账时定出来的几张票、各含哪几餐、为什么（只记录、给结账单与小票看，不参与计算）。
-- 两条 CHECK 都在当时的约束上追加（读出原表达式再 OR，同 560、857），先 NOT VALID，868 再校验。只加列、改约束，不改数据。
-- 风险已知：checkout_bills、bill_lines 是大表，加可空列不重写表；auto_pick 带常量默认值也不重写表。
-- 回滚：先 docs/rollback/868_ticket_pick_validate.down.sql，再 docs/rollback/867_ticket_pick.down.sql。
ALTER TABLE ticket_types ADD COLUMN IF NOT EXISTS auto_pick boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN ticket_types.auto_pick IS '1206-07：参与结账时按实际定票种（在勾了的在用票种里取应收最少的）；默认不参与，免票勾了也不参与';

ALTER TABLE checkout_bills ADD COLUMN IF NOT EXISTS ticket_detail jsonb;
COMMENT ON COLUMN checkout_bills.ticket_detail IS '1206-06 / 07 / 08：结账时定出来的门票——cards 每张票（票种、档、档位价分、各含哪几餐、另收的餐价分）、reason 为什么、auto 是否按实际判定、mealAmount 随票餐费（分）；只记录，不参与计算；升级前的为空';

DO $$
DECLARE expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'meal_entries'::regclass AND conname = 'meal_entries_kind_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 meal_entries_kind_check 约束不存在'; END IF;
  IF position('''ticket''' IN expression) = 0 THEN
    ALTER TABLE meal_entries DROP CONSTRAINT meal_entries_kind_check;
    EXECUTE format('ALTER TABLE meal_entries ADD CONSTRAINT meal_entries_kind_check CHECK ((%s) OR kind = ''ticket'') NOT VALID', expression);
  END IF;

  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = 'bill_lines'::regclass AND conname = 'bill_lines_charge_kind_check';
  IF expression IS NULL THEN RAISE EXCEPTION '原 bill_lines_charge_kind_check 约束不存在'; END IF;
  IF position('''meal_extra''' IN expression) = 0 THEN
    ALTER TABLE bill_lines DROP CONSTRAINT bill_lines_charge_kind_check;
    EXECUTE format('ALTER TABLE bill_lines ADD CONSTRAINT bill_lines_charge_kind_check CHECK ((%s) OR charge_kind = ''meal_extra'') NOT VALID', expression);
  END IF;
END $$;
COMMENT ON COLUMN meal_entries.kind IS 'included 含餐抵扣（餐费折成 0）/ paid 裸票照价收 / ticket 随门票结（1206-07：那一行折成 0，结账时按定出来的票含不含另收「随票餐费」）';
