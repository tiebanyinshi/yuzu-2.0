-- 回滚 783_gf_op_fences_validate.sql（8.2.46）：只是校验约束，没有要撤的数据；先回滚它，再回滚 782（约束整个换回去）。
DELETE FROM schema_migrations WHERE version = '783_gf_op_fences_validate.sql';
