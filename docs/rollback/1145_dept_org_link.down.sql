-- 回滚 1145_dept_org_link.sql（部门档案跟着组织架构，docs/DEPT_ORG.md）。先停服务、先备份；先回滚 1146 与之后本线的迁移；只在回到这一版以前的版本时执行。
-- 会丢掉：部门档案与组织架构的对应关系，以后组织架构里改名、新建部门不再带着部门档案变。
-- 不动的：按组织架构建好的部门与小仓、里面的库存和单据、员工的领料小仓、停用了的旧部门（要用在「部门档案」里启用）。
-- 名称超过 16 个字的部门照旧留着：约束按旧的 16 个字放回去，只管以后新写的。
BEGIN;
DROP TRIGGER org_departments_link ON org_departments;
DROP FUNCTION yuzu_org_department_link();
ALTER TABLE departments DROP COLUMN org_key;
ALTER TABLE departments DROP CONSTRAINT departments_name_check;
ALTER TABLE departments ADD CONSTRAINT departments_name_check CHECK (char_length(name) BETWEEN 1 AND 16) NOT VALID;
DELETE FROM schema_migrations WHERE version = '1145_dept_org_link.sql';
COMMIT;
