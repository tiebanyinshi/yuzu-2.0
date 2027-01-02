-- 平板免密选区点单与全区域酒水另收费（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 4.5 节，编号 MX1–MX20）：
--   emenu_orders：自助桌带手牌的单拆成两张账（自助菜品记桌台账单、折成 0；另收费的酒水照价记客人手牌账单，MX7），来访与开台两样都记；
--     drinks_total 是另收费的合计（分），drinks_order_no 是酒水那张出品单号（和自助菜品的不是同一个号，厨房单头才认得清桌和手牌）。
--     只有两样都记的单才有 drinks_total；只记来访的（收费区）、只记开台的（断网补单、旧平板只填桌号）照旧；
--   table_sessions.visit_id：手牌开台必须有、收费台必须空（照旧）；自助桌可有可无，第一张带手牌的单把手牌记到这次开台上（MX12）；
--   kitchen_items.buffet_session_id：自助桌上另收费的酒水挂在手牌账单上（visit_id），这一列记着是哪次自助开台点的——
--     换了台跟着显示新桌名，桌台页列得出这一桌的酒水；别的出品单为空；
--   「点单密码」设置：平板打开不再输密码，下单是唯一的关口（MX4）。程序里的默认值从「不要」改成「要」，存成「不要」的一起改成「要」，
--     全公司的一份与各门店单独设的都改；没存这一项的直接用新默认。店里要关的，升级以后在「餐饮设置 → 平板点餐」关。
-- 换掉与新加的约束先 NOT VALID，1206 再校验，出品单的索引也在 1206 建（不挡写入）。
-- 风险已知：两张已有表的约束只放宽不收紧（已有行都满足）；emenu_orders 加两列、kitchen_items 加一列都可空，已有行不改；
--   设置只改 emenu_rules 里 requirePin 这一项（不是账本、不是单据），其余各项原样保留。
-- 回滚：docs/rollback/1205_emenu_buffet_drinks.down.sql。

ALTER TABLE emenu_orders ADD COLUMN drinks_total bigint;
ALTER TABLE emenu_orders ADD COLUMN drinks_order_no text;
ALTER TABLE emenu_orders DROP CONSTRAINT emenu_orders_owner_check;
ALTER TABLE emenu_orders ADD CONSTRAINT emenu_orders_owner_check CHECK (visit_id IS NOT NULL OR table_session_id IS NOT NULL) NOT VALID;
ALTER TABLE emenu_orders ADD CONSTRAINT emenu_orders_drinks_check CHECK (
  (drinks_total IS NOT NULL) = (visit_id IS NOT NULL AND table_session_id IS NOT NULL)
  AND (drinks_total IS NULL OR drinks_total BETWEEN 0 AND total)
  AND (drinks_order_no IS NULL OR drinks_total IS NOT NULL)) NOT VALID;
COMMENT ON COLUMN emenu_orders.visit_id IS '填了手牌的单：这位客人的来访。收费区的桌整单记在他的手牌账单上；自助桌只有另收费的酒水记在他的手牌账单上（同时有 table_session_id）';
COMMENT ON COLUMN emenu_orders.table_session_id IS '自助桌的单：这张桌的这次开台，自助菜品记在它的账单上、折成 0。没填手牌的（断网补单、旧平板）只有它，整单都在这张账单上；收费区的单为空';
COMMENT ON COLUMN emenu_orders.order_no IS '厨房出品单号；自助桌带手牌的单是自助菜品那一张的（只点了酒水的为空），酒水那一张见 drinks_order_no';
COMMENT ON COLUMN emenu_orders.drinks_total IS '自助桌带手牌的单：另收费的酒水合计（分），记在客人手牌账单上，已含在 total 里；没点酒水的为 0，别的单为空';
COMMENT ON COLUMN emenu_orders.drinks_order_no IS '自助桌带手牌的单：酒水那张厨房出品单号；没点酒水的与别的单为空';

ALTER TABLE table_sessions DROP CONSTRAINT table_sessions_tag_visit_check;
ALTER TABLE table_sessions ADD CONSTRAINT table_sessions_tag_visit_check CHECK (
  (kind <> 'tag' OR visit_id IS NOT NULL) AND (kind <> 'regular' OR visit_id IS NULL)) NOT VALID;
COMMENT ON COLUMN table_sessions.visit_id IS '手牌开台（kind = tag）：这张桌记菜的那位客人的来访。自助桌（buffet）：第一张带手牌的单是谁点的，只用来带出手牌，账看每一单；收银先开、还没点过的为空。收费台为空';

ALTER TABLE kitchen_items ADD COLUMN buffet_session_id bigint;
ALTER TABLE kitchen_items ADD CONSTRAINT kitchen_items_buffet_session_id_fkey FOREIGN KEY (buffet_session_id) REFERENCES table_sessions (id) NOT VALID;
ALTER TABLE kitchen_items ADD CONSTRAINT kitchen_items_buffet_session_check CHECK (buffet_session_id IS NULL OR visit_id IS NOT NULL) NOT VALID;
COMMENT ON COLUMN kitchen_items.buffet_session_id IS '自助桌上另收费的酒水（账记在 visit_id 那位客人手牌上）：是哪次自助开台点的，送到那次开台现在的桌。自助菜品看 table_session_id，别的出品单为空';

UPDATE settings SET value = jsonb_set(value, '{requirePin}', 'true'::jsonb), updated_at = now()
WHERE key = 'emenu_rules' AND value -> 'requirePin' = 'false'::jsonb;

UPDATE store_settings SET value = jsonb_set(value, '{requirePin}', 'true'::jsonb), updated_at = now()
WHERE key = 'emenu_rules' AND value -> 'requirePin' = 'false'::jsonb;
