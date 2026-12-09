-- 回滚 942_cashier_member_validate.sql：去掉几条索引（校验过的约束留着无妨，941 的回滚会去掉），去掉迁移记录。先停服务、先备份。
DROP INDEX IF EXISTS visits_pay_by_visit_idx;
DROP INDEX IF EXISTS visits_member_attached_by_idx;
DROP INDEX IF EXISTS member_pin_events_store_date_idx;
DROP INDEX IF EXISTS member_pin_events_staff_idx;
DROP INDEX IF EXISTS member_pin_events_member_idx;
DELETE FROM schema_migrations WHERE version = '942_cashier_member_validate.sql';
