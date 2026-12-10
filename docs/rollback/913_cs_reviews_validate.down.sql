-- 回滚 913_cs_reviews_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 912。
DELETE FROM schema_migrations WHERE version = '913_cs_reviews_validate.sql';
