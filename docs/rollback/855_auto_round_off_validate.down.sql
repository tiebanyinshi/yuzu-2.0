-- 回滚 855_auto_round_off_validate.sql（门店需求 1205-18）：只是校验约束，没有要撤的数据；先回滚它，再回滚 854。
DELETE FROM schema_migrations WHERE version = '855_auto_round_off_validate.sql';
