-- 回滚 961_face_review_batch_op_validate.sql：只校验过约束，没有要撤的东西；先回滚它，再回滚 960。
DELETE FROM schema_migrations WHERE version = '961_face_review_batch_op_validate.sql';
