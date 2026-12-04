-- 回滚 818_cabinet_tier.sql（8.3.36 柜况并入发卡台；先执行 819_cabinet_tier_validate.down.sql，单独执行这一份也一并撤掉 819）。
-- 先停服务、先备份；只在回到 8.3.35 时执行。
-- 会丢掉：每张手牌设的上柜 / 下柜（后台重新设）。
-- 回退前先把单牌的上下柜配置导出存好（测试会话 8.3.36 验收建议），再回到新版时按导出的写回：
--   \copy (SELECT id, code, cabinet_tier FROM hand_tags WHERE cabinet_tier IS NOT NULL) TO 'hand_tags_cabinet_tier.csv' CSV HEADER
BEGIN;
DROP INDEX IF EXISTS visits_tag_closed_idx;
ALTER TABLE hand_tags DROP CONSTRAINT IF EXISTS hand_tags_cabinet_tier_check;
ALTER TABLE hand_tags DROP COLUMN IF EXISTS cabinet_tier;
DELETE FROM schema_migrations WHERE version IN ('818_cabinet_tier.sql', '819_cabinet_tier_validate.sql');
COMMIT;
