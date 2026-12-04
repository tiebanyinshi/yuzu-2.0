-- yuzu:no-transaction
-- QM14 S1 接 794：training_blobs 新加的约束与外键单独 VALIDATE（新列全是默认值或空，校验很快）；建库外对象登记的外键索引、
-- 后台核对按「最久没核对」取的索引。
-- （不在事务里跑：794 那一批先提交；校验只拿 SHARE UPDATE EXCLUSIVE。）索引不用 CONCURRENTLY（同 819 的说明：升级用例整份执行迁移文件），
-- 新列全空、新表空表，建得很快。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/795_blob_offload_validate.down.sql。
ALTER TABLE training_blobs VALIDATE CONSTRAINT training_blobs_storage_check;
ALTER TABLE training_blobs VALIDATE CONSTRAINT training_blobs_object_id_fkey;
CREATE INDEX IF NOT EXISTS training_blobs_object_id_fk_idx ON training_blobs (object_id) WHERE object_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS blob_objects_verify_idx ON blob_objects (verified_at NULLS FIRST, id);
