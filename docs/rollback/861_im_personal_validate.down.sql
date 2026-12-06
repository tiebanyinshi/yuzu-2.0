-- 回滚 861_im_personal_validate.sql：只是校验约束，没有要撤的数据；先回滚它，再回滚 860。
DELETE FROM schema_migrations WHERE version = '861_im_personal_validate.sql';
