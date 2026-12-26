-- 「员工食堂」单独一个小仓（店主 2026-12-26「单独设员工食堂小仓」，设计见 docs/DEPT_ORG.md 第 6 节）：员工餐的食材领到这里，成本不和出品部给客人做菜的混在一起。
--   ① 部门档案里名字带「食堂」「饭堂」的已经有了就接着用（停用的启用），没有的补一个「员工食堂」；小仓由 029 的触发器自动建。不进组织架构，不多出一个岗位部门；
--   ② 员工食堂设置里的「食堂部门」（settings.canteen.departmentId，8.2.47 起页面上不再选）指到它，部门档案按它认哪个是食堂。
-- 只补一行部门、改一项设置，不动结构、库存、单据、金额。
-- 回滚：docs/rollback/1151_canteen_warehouse.down.sql。
DO $$
DECLARE
  dept bigint;
BEGIN
  SELECT d.id INTO dept FROM departments d WHERE d.name ~ '(食堂|饭堂)'
  ORDER BY d.id = (SELECT CASE WHEN jsonb_typeof(value -> 'departmentId') = 'number' THEN (value ->> 'departmentId')::bigint END FROM settings WHERE key = 'canteen') DESC NULLS LAST,
           d.active DESC, d.name = '员工食堂' DESC, d.id
  LIMIT 1;
  IF dept IS NULL THEN
    INSERT INTO departments (name, sort_order) VALUES ('员工食堂', 900) RETURNING id INTO dept;
  ELSE
    UPDATE departments SET active = true WHERE id = dept AND NOT active;
  END IF;
  INSERT INTO settings (key, value) VALUES ('canteen', jsonb_build_object('departmentId', dept))
  ON CONFLICT (key) DO UPDATE SET value = settings.value || EXCLUDED.value, updated_at = now()
  WHERE settings.value -> 'departmentId' IS DISTINCT FROM EXCLUDED.value -> 'departmentId';
END $$;
