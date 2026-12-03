-- 回滚 801_bill_lock_validate.sql（8.3.27）：只是校验约束、建索引，没有要撤的数据；先回滚它，再回滚 800（列与约束一并删掉）。
DROP INDEX IF EXISTS audit_logs_bill_lock_idx;
DROP INDEX IF EXISTS visits_bill_locked_open_idx;
DROP INDEX IF EXISTS visits_bill_locked_by_idx;
DELETE FROM schema_migrations WHERE version = '801_bill_lock_validate.sql';
