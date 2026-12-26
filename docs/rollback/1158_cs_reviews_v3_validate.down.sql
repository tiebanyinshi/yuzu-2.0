-- 回滚 1158_cs_reviews_v3_validate.sql：只校验过约束，没有要撤的结构；先回滚它，再回滚 1157。
DELETE FROM schema_migrations WHERE version = '1158_cs_reviews_v3_validate.sql';
