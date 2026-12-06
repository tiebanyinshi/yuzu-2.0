-- yuzu:no-transaction
-- 1205-11 接 856：手牌新加的外键与两条约束单独 VALIDATE（新列全空、已有的牌号都满足，校验很快）；建占位牌指向实体手牌的外键索引。
-- （不在事务里跑：856 那一批先提交；校验只拿 SHARE UPDATE EXCLUSIVE。）索引不用 CONCURRENTLY（同 819、823 的说明：升级用例整份执行迁移文件），
-- 是部分索引、新列全空，建得很快。已做过的再跑一遍什么也不做。
-- 风险已知：只校验约束、建索引，不改数据。回滚：docs/rollback/859_team_leave_tag_release_validate.down.sql。
ALTER TABLE hand_tags VALIDATE CONSTRAINT hand_tags_placeholder_of_fkey;
ALTER TABLE hand_tags VALIDATE CONSTRAINT hand_tags_placeholder_check;
ALTER TABLE hand_tags VALIDATE CONSTRAINT hand_tags_code_check;
CREATE INDEX IF NOT EXISTS hand_tags_placeholder_of_fk_idx ON hand_tags (placeholder_of) WHERE placeholder_of IS NOT NULL;
