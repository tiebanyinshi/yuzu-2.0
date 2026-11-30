-- 回滚 777_org_positions_v8241.sql（8.2.41 保安部、技术支持部与自建部门的岗位）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 有账号用了保安部、技术支持部或自建部门的岗位时中止：先在「员工账号」里把他们换到别的岗位（或停用后改岗位）再回滚。
-- 会丢掉：这两个部门与它们的岗位、自建部门的岗位与建议权限；迁移时改名加了「（自建）」的部门不改回（名字在组织架构里改）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM staff WHERE position ~ '^(security|tech|x[a-z]{9})\.(lead|staff)$') THEN
    RAISE EXCEPTION '有账号用了保安部、技术支持部或自建部门的岗位，先改掉再回滚';
  END IF;
  IF EXISTS (SELECT 1 FROM position_config_log WHERE position_key ~ '^(security|tech|x[a-z]{9})\.(lead|staff)$') THEN
    RAISE EXCEPTION '这些岗位的建议权限改过（有变更记录），不能整个删掉';
  END IF;
END $$;
DELETE FROM position_suggestions WHERE position_key ~ '^(security|tech|x[a-z]{9})\.(lead|staff)$';
DELETE FROM position_catalog WHERE key ~ '^(security|tech|x[a-z]{9})\.(lead|staff)$';
DELETE FROM org_departments WHERE key IN ('security', 'tech') AND NOT EXISTS (SELECT 1 FROM org_departments c WHERE c.parent_key IN ('security', 'tech'));
DELETE FROM schema_migrations WHERE version = '777_org_positions_v8241.sql';
COMMIT;
