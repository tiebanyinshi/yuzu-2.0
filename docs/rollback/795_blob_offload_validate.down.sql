-- 回滚 795_blob_offload_validate.sql（QM14 S1）：删掉库外对象登记的外键索引、后台核对的索引（约束随 794 的回滚一起删）；先回滚它，再回滚 794。
DROP INDEX IF EXISTS training_blobs_object_id_fk_idx;
DROP INDEX IF EXISTS blob_objects_verify_idx;
DELETE FROM schema_migrations WHERE version = '795_blob_offload_validate.sql';
