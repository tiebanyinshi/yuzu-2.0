-- 回滚 826_cabinet_tier_full.sql（柜子类型扩展为上柜 / 下柜 / 通柜；先执行 827_cabinet_tier_full_validate.down.sql，单独执行这一份也一并撤掉 827）。
-- 先停服务、先备份；只在回到本版以前的版本时执行。
-- 还有显式设成通柜（full）的手牌时中止：先在后台「手牌与前台 → 手牌池」改为「不设」或上 / 下柜再回滚。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM hand_tags WHERE cabinet_tier = 'full') THEN
    RAISE EXCEPTION '还有设成通柜（full）的手牌，先改成不设或上 / 下柜再回滚';
  END IF;
END $$;
ALTER TABLE hand_tags DROP CONSTRAINT IF EXISTS hand_tags_cabinet_tier_check;
ALTER TABLE hand_tags ADD CONSTRAINT hand_tags_cabinet_tier_check CHECK (cabinet_tier IS NULL OR cabinet_tier IN ('upper', 'lower'));
COMMENT ON COLUMN hand_tags.cabinet_tier IS '上柜还是下柜（8.3.36 I10）：upper 上柜 / lower 下柜；空 = 没设（发卡台按前台规则的单双号提示，或不提示）。只做提示，发牌不按它自动分';
DELETE FROM schema_migrations WHERE version IN ('826_cabinet_tier_full.sql', '827_cabinet_tier_full_validate.sql');
COMMIT;
