-- 回滚 845_room_set_meals.sql：删掉包房套餐表。包房套餐的菜、价目、套餐内容都不动（回滚以后照旧是普通套餐，人数范围丢掉）。
-- 已经设过包房套餐时中止：先在后台「包房菜品管理」记下每个套餐的人数范围，或导出留底后再手动处理。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM room_set_meals) THEN
    RAISE EXCEPTION '已经设过包房套餐（room_set_meals 有记录），回滚前请先导出留底';
  END IF;
END $$;
DROP TABLE room_set_meals;
DELETE FROM schema_migrations WHERE version = '845_room_set_meals.sql';
