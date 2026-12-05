-- 1205-11（店主 2026-12-05）团队非主手牌直接结账即挂主离场：成员离场时手牌交回，这张手牌马上能发给别的客人；
-- 离场那位没结的账照旧锁着、挂在团里，跟主手牌一起结（docs/LOCKING.md 第 1 节「团队接待」，frontdesk/team-leave.ts）。
--   · 做法：办离场的事务里把那一次来访从原来的实体手牌换到一张「离场占位牌」上（同换牌，记一条换牌记录 visit_tag_changes），
--     实体手牌上就没有在店的来访了。按牌号、芯片号找在店客人的地方（发牌、收银台、点单、钟房、房态、泡池、餐厅入口、电子菜单……）
--     照旧只会找到实体手牌上的那一位（新客人），找不到离场的那位；「一张手牌只有一位在店客人」的部分唯一索引 visits_tag_open_uq 不用改；
--   · 占位牌：hand_tags 新加 placeholder_of（指向原来那张实体手牌）。牌号是原牌号加「离」（A012离、A012离2……），停用并标已删除
--     （手牌池、手牌管理、柜况、导入都不列也不动它，发不出去），没有芯片号；一次离场一张、不重复用（反结账恢复在店时不会撞上别人）；
--   · 牌号的格式约束换成允许占位牌的那一版（实体手牌照旧 0–2 位大写字母 + 1–5 位数字）。
-- 旧表新加的外键与约束先 NOT VALID，859（不在事务里）再 VALIDATE 并建外键索引。
-- 风险已知：hand_tags 加一列（没有默认值，不重写表）；牌号约束换一版（已有的牌号都满足旧的那一条，也就满足新的）。
-- 回滚：docs/rollback/856_team_leave_tag_release.down.sql（先执行 859 的；还有在店的来访挂在占位牌上时中止）。

ALTER TABLE hand_tags ADD COLUMN IF NOT EXISTS placeholder_of bigint;
ALTER TABLE hand_tags ADD CONSTRAINT hand_tags_placeholder_of_fkey FOREIGN KEY (placeholder_of) REFERENCES hand_tags (id) NOT VALID;
ALTER TABLE hand_tags ADD CONSTRAINT hand_tags_placeholder_check
  CHECK (placeholder_of IS NULL OR (placeholder_of <> id AND NOT active AND deleted_at IS NOT NULL AND card_uid IS NULL AND NOT locked AND service_status = 'normal')) NOT VALID;
ALTER TABLE hand_tags DROP CONSTRAINT IF EXISTS hand_tags_code_check;
ALTER TABLE hand_tags ADD CONSTRAINT hand_tags_code_check
  CHECK (code ~ '^[A-Z]{0,2}[0-9]{1,5}$' OR (placeholder_of IS NOT NULL AND code ~ '^[A-Z]{0,2}[0-9]{1,5}离[0-9]{0,6}$')) NOT VALID;
COMMENT ON COLUMN hand_tags.placeholder_of IS
  '1205-11：团队成员先离场收回手牌时，离场那一次来访换到的「离场占位牌」指向原来的实体手牌（停用、已删除、没有芯片号，发不出去）；实体手牌为空';
