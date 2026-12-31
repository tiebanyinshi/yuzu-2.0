-- 回滚 1193_large_group_visit_ids_cap_validate.sql：仅校验了 1192 的约束，没有结构变更，只去掉迁移记录；回退整项时再执行 1192 的回滚。
DELETE FROM schema_migrations WHERE version = '1193_large_group_visit_ids_cap_validate.sql';
