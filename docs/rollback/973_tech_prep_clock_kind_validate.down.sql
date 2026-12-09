-- 回滚 973_tech_prep_clock_kind_validate.sql：VALIDATE 不用撤，只删登记（972 的回滚会连约束一起删）。
DELETE FROM schema_migrations WHERE version = '973_tech_prep_clock_kind_validate.sql';
