-- 回滚 820_group_reception.sql（8.3.38 团队接待上；先执行 821_group_reception_validate.down.sql，单独执行这一份也一并撤掉 821）。
-- 先停服务、先备份；只在回到 8.3.37 时执行。
-- 会丢掉：管家套餐、团队预订、负责人签字、岗位建议权限里的「团队预订」（配置日志照旧留着）；来访与同行组上记的团队预订、主手牌、买单方式（已发的牌照旧在店，变成普通的同行组）。
BEGIN;
DROP INDEX IF EXISTS visits_group_booking_id_fk_idx;
DROP INDEX IF EXISTS visit_groups_group_booking_id_fk_idx;
DROP INDEX IF EXISTS visit_groups_master_visit_id_fk_idx;
ALTER TABLE visit_groups DROP CONSTRAINT IF EXISTS visit_groups_team_check;
ALTER TABLE visit_groups DROP CONSTRAINT IF EXISTS visit_groups_pay_mode_check;
ALTER TABLE visit_groups DROP CONSTRAINT IF EXISTS visit_groups_master_visit_id_fkey;
ALTER TABLE visit_groups DROP CONSTRAINT IF EXISTS visit_groups_group_booking_id_fkey;
ALTER TABLE visit_groups DROP COLUMN IF EXISTS master_cover_rules;
ALTER TABLE visit_groups DROP COLUMN IF EXISTS pay_mode;
ALTER TABLE visit_groups DROP COLUMN IF EXISTS master_visit_id;
ALTER TABLE visit_groups DROP COLUMN IF EXISTS group_booking_id;
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_group_booking_id_fkey;
ALTER TABLE visits DROP COLUMN IF EXISTS group_booking_id;
DELETE FROM position_suggestions WHERE permission = 'group.manage';
DROP TABLE IF EXISTS visit_signatures;
DROP TABLE IF EXISTS group_bookings;
DROP TABLE IF EXISTS group_packages;
DELETE FROM schema_migrations WHERE version IN ('820_group_reception.sql', '821_group_reception_validate.sql');
COMMIT;
