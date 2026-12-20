-- 回滚 1004_benefit_room_groups.sql：删掉包房房费折扣的房间类型这一列（按价格表收的房费明细就打不上会员折扣了，先关「新房费计价」）。
ALTER TABLE benefits DROP CONSTRAINT benefits_discount_room_groups_check;
ALTER TABLE benefits DROP COLUMN discount_room_groups;
DELETE FROM schema_migrations WHERE version = '1004_benefit_room_groups.sql';
