-- 回滚 940_team_revamp_validate.sql：校验过的类型约束留着无妨（939 的回滚会去掉 team_preauth），只去掉迁移记录。先停服务、先备份。
DELETE FROM schema_migrations WHERE version = '940_team_revamp_validate.sql';
