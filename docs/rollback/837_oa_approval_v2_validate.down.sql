-- 回滚 837_oa_approval_v2_validate.sql（8.3.64）：只是校验约束，没有要撤的数据；先回滚它，再回滚 836。
DELETE FROM schema_migrations WHERE version = '837_oa_approval_v2_validate.sql';
