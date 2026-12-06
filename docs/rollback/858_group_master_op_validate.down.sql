-- 回滚 858_group_master_op_validate.sql（8.3.90）：只校验过约束，没有要撤的东西（约束随 857 的回滚一起改回）；先回滚它，再回滚 857。
DELETE FROM schema_migrations WHERE version = '858_group_master_op_validate.sql';
