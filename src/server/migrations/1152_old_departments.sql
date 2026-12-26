-- 旧小仓收掉（店主 2026-12-26「小仓是按部门来，其他的小仓需要你帮我删除，比如其实SPA就是康美部的，之前命名不对」，设计见 docs/DEPT_ORG.md 第 7 节）：
--   ① yuzu_drop_department：不在组织架构里、从来没用过的部门连小仓一起删；有一条记录挂着就删不掉（外键拦着），原样留下；
--   ② yuzu_take_department：旧部门其实就是组织架构里的某个部门、只是名字起错了——名称、对应关系换到旧的那一行上，新建出来还没用过的那一行删掉。
--      库存、单据、流水一行不动，自然都成了新名称的；两边都用过的合不到一起，返回 false；
--   ③ 系统自带的 6 个旧部门：没用过的删掉；「SPA」还有记录的改成康美部。其余有记录的留着，店主在「部门档案」里选归到哪个部门。
-- 风险已知：只删从来没用过的部门行和它的空小仓；仓库守卫只在删整个部门时放行，单独删小仓、删总仓和门店主仓、删有记录的小仓照旧不行，归属照旧不能改。
-- 回滚：docs/rollback/1152_old_departments.down.sql。

CREATE OR REPLACE FUNCTION yuzu_warehouse_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- 只有 yuzu_drop_department 把部门和小仓一起删时放行（它在事务里记下正在删的部门），单独删小仓会留下没有小仓的部门
    IF OLD.kind <> 'department' OR current_setting('yuzu.drop_department', true) IS DISTINCT FROM OLD.department_id::text THEN
      RAISE EXCEPTION '仓库不能删除或改归属' USING ERRCODE = 'P0001';
    END IF;
    -- 扣料的两张表和扣料规则（各店一份）记着仓库编号、没有外键：这里补上，别的都有外键拦着
    IF EXISTS (SELECT 1 FROM stock_usage_batches WHERE warehouse_id = OLD.id) OR EXISTS (SELECT 1 FROM stock_usage_events WHERE warehouse_id = OLD.id)
      OR EXISTS (SELECT 1 FROM (SELECT value FROM settings WHERE key = 'stock_usage_rules' UNION ALL SELECT value FROM store_settings WHERE key = 'stock_usage_rules') r
                 WHERE to_jsonb(OLD.id) IN (r.value -> 'saleWarehouseId', r.value -> 'recipeWarehouseId')) THEN
      RAISE EXCEPTION '这个小仓有扣料记录或设成了扣料的仓，不能删除' USING ERRCODE = 'foreign_key_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.kind, NEW.department_id, NEW.store_id) IS DISTINCT FROM (OLD.kind, OLD.department_id, OLD.store_id) THEN
    RAISE EXCEPTION '仓库不能删除或改归属' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION yuzu_drop_department(dept bigint) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  -- 没有外键的两处：食堂设置、签批单里记的申请人所在部门
  IF EXISTS (SELECT 1 FROM settings WHERE key = 'canteen' AND value -> 'departmentId' = to_jsonb(dept))
    OR EXISTS (SELECT 1 FROM gf_flows WHERE seat_snapshot -> 'homeDepartmentId' = to_jsonb(dept)) THEN
    RETURN false;
  END IF;
  -- 盘点提醒是系统自己发的，不算用过
  DELETE FROM stock_count_reminders WHERE warehouse_id IN (SELECT id FROM warehouses WHERE department_id = dept);
  PERFORM set_config('yuzu.drop_department', dept::text, true);
  DELETE FROM warehouses WHERE department_id = dept;
  PERFORM set_config('yuzu.drop_department', '', true);
  DELETE FROM departments WHERE id = dept;
  RETURN FOUND;
EXCEPTION WHEN foreign_key_violation THEN
  RETURN false;
END $$;
COMMENT ON FUNCTION yuzu_drop_department(bigint) IS '删掉从来没用过的部门和它的空小仓；有记录挂着的删不掉、原样留下，返回 false';

CREATE FUNCTION yuzu_take_department(old_id bigint, target_id bigint) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
  t departments%ROWTYPE;
BEGIN
  SELECT * INTO t FROM departments WHERE id = target_id AND org_key IS NOT NULL;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM departments WHERE id = old_id AND org_key IS NULL) THEN RETURN false; END IF;
  -- 领料小仓设成新建那一行的人先挪过来，不然它算用过、删不掉；删不掉时这一句一起退回
  UPDATE staff SET department_id = old_id WHERE department_id = target_id;
  IF NOT yuzu_drop_department(target_id) THEN
    RAISE EXCEPTION '两个部门都用过' USING ERRCODE = 'foreign_key_violation';
  END IF;
  UPDATE departments SET name = t.name, org_key = t.org_key, sort_order = t.sort_order, active = true, head_id = coalesce(t.head_id, head_id) WHERE id = old_id;
  RETURN true;
EXCEPTION WHEN foreign_key_violation THEN
  RETURN false;
END $$;
COMMENT ON FUNCTION yuzu_take_department(bigint, bigint) IS '旧部门就是组织架构里的那个部门：旧的一行换上它的名称和对应关系，记录都留在原来那一行；那个部门自己也用过的不换，返回 false';

DO $$
DECLARE
  d record;
BEGIN
  FOR d IN SELECT id, name FROM departments WHERE org_key IS NULL AND name IN ('浴区', '保洁', 'SPA', '水吧', '前台', '餐饮') ORDER BY id LOOP
    CONTINUE WHEN yuzu_drop_department(d.id);
    IF d.name = 'SPA' THEN
      PERFORM yuzu_take_department(d.id, (SELECT id FROM departments WHERE org_key = 'kangmei'));
    END IF;
  END LOOP;
END $$;
