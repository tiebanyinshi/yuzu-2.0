-- 回滚 905_buffet_tables_validate.sql（只校验过约束，没有改数据）：去掉迁移记录即可。先停服务、先备份。
DELETE FROM schema_migrations WHERE version = '905_buffet_tables_validate.sql';
