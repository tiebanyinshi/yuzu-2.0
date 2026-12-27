-- 回滚 1159_old_departments_quota.sql（旧部门归并修好、旧部门收掉，docs/DEPT_ORG.md 第 7 节）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 每周额度公示改回一律不许删，yuzu_drop_department 改回 1152 的写法。删掉的旧部门从来没用过，不用找回；改成前厅部、餐饮部、娱乐部、康美部的那一行就是那个部门，记录都在；
-- 停用了的「浴区」等要接着用，在「部门档案」里启用。
BEGIN;
CREATE OR REPLACE TRIGGER gf_quota_weeks_append_only BEFORE UPDATE OR DELETE ON gf_quota_weeks FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
DROP FUNCTION IF EXISTS yuzu_quota_week_guard();
CREATE OR REPLACE FUNCTION yuzu_drop_department(dept bigint) RETURNS boolean LANGUAGE plpgsql AS $$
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
DELETE FROM schema_migrations WHERE version = '1159_old_departments_quota.sql';
COMMIT;
