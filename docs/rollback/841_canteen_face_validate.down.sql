-- 回滚 841_canteen_face_validate.sql（8.3.86）：只是校验约束，没有要撤的数据；先回滚它，再回滚 840。
DELETE FROM schema_migrations WHERE version = '841_canteen_face_validate.sql';
