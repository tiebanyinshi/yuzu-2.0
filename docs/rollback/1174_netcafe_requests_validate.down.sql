-- 1174 仅确认约束，回到 1173 保留已通过校验的约束。需要退整个功能时再执行 1173 的回滚。
DELETE FROM schema_migrations WHERE version = '1174_netcafe_requests_validate.sql';
