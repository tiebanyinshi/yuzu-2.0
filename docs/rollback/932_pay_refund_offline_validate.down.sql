-- 回滚 932_pay_refund_offline_validate.sql：校验过的约束留着无妨（旧版本不写这两列），只去掉迁移记录。先停服务、先备份。
DELETE FROM schema_migrations WHERE version = '932_pay_refund_offline_validate.sql';
