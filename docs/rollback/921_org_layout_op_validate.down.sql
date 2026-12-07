-- 回滚 921_org_layout_op_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 920。
DELETE FROM schema_migrations WHERE version = '921_org_layout_op_validate.sql';
