-- 回滚 1205_emenu_buffet_drinks.sql（平板免密选区点单与全区域酒水另收费）。先停服务、先备份；只在确认要退回这一版以前时执行，先回滚 1206。
-- 已经有自助桌带手牌的单、自助桌的酒水时中止：那几单的酒水记在手牌账单上，旧版本的自检按「一单一张账」核对会报不一致，
-- 旧约束也不许一单两样都记。点餐单只追加、不能改写，所以不能只回滚——往前修，或按回滚预案恢复升级前的备份。
-- 「点单密码」改成「要」的不改回去：分不出哪些是 1205 改的、哪些是店里自己开的。旧版本照样认「要」，想关在「餐饮设置 → 平板点餐」关。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM emenu_orders WHERE visit_id IS NOT NULL AND table_session_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM table_sessions WHERE kind = 'buffet' AND visit_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM kitchen_items WHERE buffet_session_id IS NOT NULL) THEN
    RAISE EXCEPTION '已经有自助桌带手牌的单，不能回滚 1205（旧版本认不得一单两张账）';
  END IF;
END $$;
ALTER TABLE kitchen_items DROP CONSTRAINT kitchen_items_buffet_session_check;
ALTER TABLE kitchen_items DROP CONSTRAINT kitchen_items_buffet_session_id_fkey;
ALTER TABLE kitchen_items DROP COLUMN buffet_session_id;
ALTER TABLE table_sessions DROP CONSTRAINT table_sessions_tag_visit_check;
ALTER TABLE table_sessions ADD CONSTRAINT table_sessions_tag_visit_check CHECK ((kind = 'tag') = (visit_id IS NOT NULL));
COMMENT ON COLUMN table_sessions.visit_id IS '手牌开台（kind = tag）：这张桌记菜的那位客人的来访（平板上下第一单前能换手牌）；别的开台为空';
ALTER TABLE emenu_orders DROP CONSTRAINT emenu_orders_drinks_check;
ALTER TABLE emenu_orders DROP CONSTRAINT emenu_orders_owner_check;
ALTER TABLE emenu_orders ADD CONSTRAINT emenu_orders_owner_check CHECK ((visit_id IS NULL) <> (table_session_id IS NULL));
ALTER TABLE emenu_orders DROP COLUMN drinks_order_no;
ALTER TABLE emenu_orders DROP COLUMN drinks_total;
COMMENT ON COLUMN emenu_orders.visit_id IS '填了手牌的单：记在这位客人的来访上（与 table_session_id 有且只有一个）';
COMMENT ON COLUMN emenu_orders.table_session_id IS '只填桌号、没填手牌的单：记在这张桌的这次开台上（自助桌，ZB1）';
COMMENT ON COLUMN emenu_orders.order_no IS '厨房出品单号';
DELETE FROM schema_migrations WHERE version = '1205_emenu_buffet_drinks.sql';
COMMIT;
