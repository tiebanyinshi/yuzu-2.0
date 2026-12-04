-- 回滚 803_away_prepay_validate.sql（8.3.28）：只是校验约束、建索引，没有要撤的数据；先回滚它，再回滚 802（列与约束一并删掉）。
DROP INDEX IF EXISTS visit_tag_locks_unlimited_idx;
DROP INDEX IF EXISTS visit_incidents_away_overdue_todo_idx;
DROP INDEX IF EXISTS visit_incidents_away_overdue_uq;
DROP INDEX IF EXISTS visit_incidents_away_lock_idx;
DELETE FROM schema_migrations WHERE version = '803_away_prepay_validate.sql';
