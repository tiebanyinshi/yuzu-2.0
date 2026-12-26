-- 回滚 1152_old_departments.sql（旧小仓收掉，docs/DEPT_ORG.md 第 7 节）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 撤掉两个函数，仓库守卫改回「一律不能删」。删掉的旧部门从来没用过，不用找回；改成康美部的那一行就是康美部，记录都在，旧版本照旧能用。
BEGIN;
DROP FUNCTION IF EXISTS yuzu_take_department(bigint, bigint);
DROP FUNCTION IF EXISTS yuzu_drop_department(bigint);
CREATE OR REPLACE FUNCTION yuzu_warehouse_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (NEW.kind, NEW.department_id, NEW.store_id) IS DISTINCT FROM (OLD.kind, OLD.department_id, OLD.store_id) THEN
    RAISE EXCEPTION '仓库不能删除或改归属' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DELETE FROM schema_migrations WHERE version = '1152_old_departments.sql';
COMMIT;
