-- 回滚 972_tech_prep_clock_kind.sql：删掉项目的钟型、准备分钟与钟单的准备期三列。
-- 门店填过的钟型、准备分钟与钟单的准备截止会丢：回滚前先导出 service_items(id, clock_kind, prep_minutes) 留底。
DROP INDEX IF EXISTS technician_sessions_prep_due_idx;
ALTER TABLE technician_sessions DROP COLUMN prep_late, DROP COLUMN prep_overdue_at, DROP COLUMN prep_until;
ALTER TABLE service_items DROP CONSTRAINT service_items_prep_minutes_check, DROP CONSTRAINT service_items_clock_kind_check;
ALTER TABLE service_items DROP COLUMN prep_minutes, DROP COLUMN clock_kind;
DELETE FROM schema_migrations WHERE version = '972_tech_prep_clock_kind.sql';
