-- 回滚 839_oa_face_v2_validate.sql（8.3.79）：只是校验约束，没有要撤的数据；先回滚它，再回滚 838。
DELETE FROM schema_migrations WHERE version = '839_oa_face_v2_validate.sql';
