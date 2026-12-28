-- 只校验已有约束，保留通过校验的约束；回退整项时再执行 1183。
DELETE FROM schema_migrations WHERE version = '1184_einvoice_followups_validate.sql';
