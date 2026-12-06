-- 回滚 864_technician_skill_items.sql（1206-04 技师「能做的项目」按单个项目勾选）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 丢掉每位技师单独勾的项目：回到旧版以后只按整类（skills）判断——只单独勾了项目、没勾整类的技师会变回「全部都能做」，回滚后请在技师名册里重新核对。
BEGIN;
ALTER TABLE technicians DROP COLUMN IF EXISTS skill_item_ids;
DELETE FROM schema_migrations WHERE version = '864_technician_skill_items.sql';
COMMIT;
