-- yuzu:no-transaction
-- 8.3.36 接 818：上下柜的约束单独 VALIDATE；建「这张牌最后一次空出来」要用的来访索引（手牌板每 10 秒取一次，按牌取离场时间的最大值，
-- 有了 (tag_id, closed_at) 就是每张牌一次索引查找，不扫这张牌全部的历史来访）。换牌记录按 from_tag_id 已有索引（480），不另建。
-- （不在事务里跑：818 那一批先提交；校验只拿 SHARE UPDATE EXCLUSIVE。）索引不用 CONCURRENTLY：升级用例整份执行迁移文件，
-- 一份里有多句的 CONCURRENTLY 会失败；建索引期间来访表的写入要等，门店的来访表几十万行以内是秒级（同 801 的说明），放在停服更新时做。
-- 已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/819_cabinet_tier_validate.down.sql。
ALTER TABLE hand_tags VALIDATE CONSTRAINT hand_tags_cabinet_tier_check;
CREATE INDEX IF NOT EXISTS visits_tag_closed_idx ON visits (tag_id, closed_at DESC) WHERE closed_at IS NOT NULL;
