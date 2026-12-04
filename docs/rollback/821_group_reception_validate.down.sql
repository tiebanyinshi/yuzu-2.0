-- 回滚 821_group_reception_validate.sql（8.3.38）：删掉按团队预订找来访、同行组的索引（约束随 820 的回滚一起删）；先回滚它，再回滚 820。
DROP INDEX IF EXISTS visits_group_booking_id_fk_idx;
DROP INDEX IF EXISTS visit_groups_group_booking_id_fk_idx;
DROP INDEX IF EXISTS visit_groups_master_visit_id_fk_idx;
DELETE FROM schema_migrations WHERE version = '821_group_reception_validate.sql';
