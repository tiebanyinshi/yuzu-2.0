-- 回滚 865_group_package_lines.sql（1206-10 团队套餐清单）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 丢掉套餐清单：回到旧版以后清单套餐变回「全部挂主手牌 / 主手牌付门票」的空规则——回滚后请在团队预订「套餐」里逐个重新配。
-- 已建的预订、同行组抄的 master_cover_rules 里多出的 lines 旧版不认、忽略（按门票、项目、分类那几项走）。
BEGIN;
ALTER TABLE group_packages DROP COLUMN IF EXISTS lines;
DELETE FROM schema_migrations WHERE version = '865_group_package_lines.sql';
COMMIT;
