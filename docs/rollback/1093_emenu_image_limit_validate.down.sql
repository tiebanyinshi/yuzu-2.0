-- 回滚 1093_emenu_image_limit_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 1092。
DELETE FROM schema_migrations WHERE version = '1093_emenu_image_limit_validate.sql';
