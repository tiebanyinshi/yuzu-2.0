-- 回滚 847_kitchen_part_hold.sql：去掉子项单的等叫。还有等叫着、没做的子项单时中止：先在点菜单里起菜（或退掉），再回滚。
-- 已退、已做的子项单上的标记随列一起删掉（只是标记，不动金额与出品状态）。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM kitchen_item_parts WHERE hold AND status = 'queued') THEN
    RAISE EXCEPTION '还有等叫着的子项单，回滚前请先起菜或退掉';
  END IF;
END $$;
ALTER TABLE kitchen_item_parts DROP CONSTRAINT kitchen_item_parts_hold_check;
ALTER TABLE kitchen_item_parts DROP COLUMN hold;
DELETE FROM schema_migrations WHERE version = '847_kitchen_part_hold.sql';
