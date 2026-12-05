-- 回滚 856_team_leave_tag_release.sql（1205-11 团队成员离场收回手牌；先执行 859_team_leave_tag_release_validate.down.sql，单独执行这一份也一并撤掉 859）。
-- 先停服务、先备份；只在回到上一版时执行。
-- 还有在店的来访挂在离场占位牌上（团队待结、还没一起结账）时中止：先在收银台把这些团一起结账，再回滚（旧版的自检会把占位牌上的在店客人报成「手牌已停用」）。
-- 已经用过的占位牌照旧留着（停用、已删除，旧版的手牌池、发牌都不列；历史单据照旧显示「A012离」这样的牌号）：
-- 这时 placeholder_of 一列也留着（旧版不读它，只去掉注释），牌号的格式约束只加不核对（NOT VALID，旧行不查、新行照查），
-- 再升级回来时照常核对；没用过占位牌的库删掉这一列，约束照旧核对。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE v.status = 'open' AND t.placeholder_of IS NOT NULL) THEN
    RAISE EXCEPTION '还有团队成员离场后挂在占位牌上的在店来访（团队待结）：先在收银台把这些团一起结账，再回滚 856';
  END IF;
END $$;
DROP INDEX IF EXISTS hand_tags_placeholder_of_fk_idx;
ALTER TABLE hand_tags DROP CONSTRAINT IF EXISTS hand_tags_code_check;
ALTER TABLE hand_tags ADD CONSTRAINT hand_tags_code_check CHECK (code ~ '^[A-Z]{0,2}[0-9]{1,5}$') NOT VALID;
ALTER TABLE hand_tags DROP CONSTRAINT IF EXISTS hand_tags_placeholder_check;
ALTER TABLE hand_tags DROP CONSTRAINT IF EXISTS hand_tags_placeholder_of_fkey;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM hand_tags WHERE placeholder_of IS NOT NULL) THEN
    COMMENT ON COLUMN hand_tags.placeholder_of IS NULL;
  ELSE
    ALTER TABLE hand_tags VALIDATE CONSTRAINT hand_tags_code_check;
    ALTER TABLE hand_tags DROP COLUMN placeholder_of;
  END IF;
END $$;
DELETE FROM schema_migrations WHERE version IN ('856_team_leave_tag_release.sql', '859_team_leave_tag_release_validate.sql');
COMMIT;
