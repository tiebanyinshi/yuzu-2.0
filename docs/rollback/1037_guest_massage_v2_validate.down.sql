-- 回滚 1037_guest_massage_v2_validate.sql：删掉 1037 新建的部分索引并移除迁移登记记录；先回滚它，再回滚 1036。
DROP INDEX IF EXISTS guest_massage_orders_target_session_id_fk_idx;
DELETE FROM schema_migrations WHERE version = '1037_guest_massage_v2_validate.sql';
