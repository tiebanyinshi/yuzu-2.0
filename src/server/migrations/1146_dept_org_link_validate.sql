-- yuzu:no-transaction
-- 1145_dept_org_link.sql 的外键与 CHECK 校验（org_key 是刚按组织架构填的；名称的上限只放宽，现有的都满足）。
-- 风险已知：VALIDATE 只取 SHARE UPDATE EXCLUSIVE 锁，不挡读写；departments 只有几十行。
-- 回滚：docs/rollback/1146_dept_org_link_validate.down.sql。

ALTER TABLE departments VALIDATE CONSTRAINT departments_org_key_fkey;
ALTER TABLE departments VALIDATE CONSTRAINT departments_name_check;
