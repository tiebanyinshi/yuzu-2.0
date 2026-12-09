-- 回滚 991_cs_reviews_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 990。
DELETE FROM schema_migrations WHERE version = '991_cs_reviews_validate.sql';
