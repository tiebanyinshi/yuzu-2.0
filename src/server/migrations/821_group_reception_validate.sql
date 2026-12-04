-- yuzu:no-transaction
-- 8.3.38 接 820：来访、同行组新加的外键与约束单独 VALIDATE（新加的列全是空或默认值，校验很快）；
-- 建按团队预订找来访（数这个团发了几张）、按团队预订与主手牌找同行组要用的索引。
-- （不在事务里跑：820 那一批先提交；校验只拿 SHARE UPDATE EXCLUSIVE。）索引不用 CONCURRENTLY（同 819 的说明：升级用例整份执行迁移文件），
-- 都是部分索引、新列全空，建得很快。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/821_group_reception_validate.down.sql。
ALTER TABLE visits VALIDATE CONSTRAINT visits_group_booking_id_fkey;
ALTER TABLE visit_groups VALIDATE CONSTRAINT visit_groups_group_booking_id_fkey;
ALTER TABLE visit_groups VALIDATE CONSTRAINT visit_groups_master_visit_id_fkey;
ALTER TABLE visit_groups VALIDATE CONSTRAINT visit_groups_pay_mode_check;
ALTER TABLE visit_groups VALIDATE CONSTRAINT visit_groups_team_check;
CREATE INDEX IF NOT EXISTS visits_group_booking_id_fk_idx ON visits (group_booking_id) WHERE group_booking_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS visit_groups_group_booking_id_fk_idx ON visit_groups (group_booking_id) WHERE group_booking_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS visit_groups_master_visit_id_fk_idx ON visit_groups (master_visit_id) WHERE master_visit_id IS NOT NULL;
