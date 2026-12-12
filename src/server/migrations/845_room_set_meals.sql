-- 餐饮菜单与包房套餐第 2 批（店主 2026-12-12 Word《餐饮菜单、包房套餐功能开发需求》第 3、4 条，docs/DINING_ROOM_SETS.md 第 4 节）：
-- 后台「包房菜品管理」。包房套餐就是一道套餐（价目项目 + dish_combo_items 的内容，价格照旧在价目里），这里只记
-- 哪道套餐是包房套餐、适合几个人（「最少～最多」，只是标注，RS6）；没有这一行的套餐照旧是普通套餐。
-- 菜与价目全公司一套（docs/CONVENTIONS.md 第 2 节），这张表也不按门店分；能在哪些分区（楼层）点照旧按店存在「能点的分区」里。
-- 保存走菜品管理同一个接口与锁（「菜品维护」咨询锁 → 这道菜与引用的菜 → 子表），不另加操作编号类型（dish_ops 自带）。
-- 外键、CHECK 先 NOT VALID，846 再 VALIDATE；外键各建索引（item_id 是主键）。
-- 风险已知：只加一张新表，不改已有的表与数据。
-- 回滚：先 docs/rollback/846_room_set_meals_validate.down.sql，再 docs/rollback/845_room_set_meals.down.sql。

CREATE TABLE room_set_meals (
  item_id     bigint PRIMARY KEY,
  min_guests  integer NOT NULL,
  max_guests  integer NOT NULL,
  updated_by  bigint NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE room_set_meals ADD CONSTRAINT room_set_meals_item_id_fkey FOREIGN KEY (item_id) REFERENCES service_items (id) NOT VALID;
ALTER TABLE room_set_meals ADD CONSTRAINT room_set_meals_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE room_set_meals ADD CONSTRAINT room_set_meals_guests_check
  CHECK (min_guests BETWEEN 1 AND 99 AND max_guests BETWEEN 1 AND 99 AND min_guests <= max_guests) NOT VALID;
CREATE INDEX room_set_meals_updated_by_fk_idx ON room_set_meals (updated_by);

COMMENT ON TABLE room_set_meals IS '包房套餐（店主 2026-12-12，docs/DINING_ROOM_SETS.md 第 4 节）：哪道套餐（价目项目）是包房套餐、适合几个人；不再是包房套餐时删掉这一行（改动记在审计里）。没有金额列：套餐的价照旧在价目里';
COMMENT ON COLUMN room_set_meals.min_guests IS '适合的最少人数（1–99，只是标注：点单时人数不在范围里只提示）';
COMMENT ON COLUMN room_set_meals.max_guests IS '适合的最多人数（1–99，不小于最少人数）';
COMMENT ON COLUMN room_set_meals.updated_by IS '最近一次设人数范围的经办人';
