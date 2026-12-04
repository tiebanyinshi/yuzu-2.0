-- yuzu:no-transaction
-- 接 826：单独 VALIDATE hand_tags_cabinet_tier_check（不在事务里，只拿 SHARE UPDATE EXCLUSIVE，不改数据）。
-- 风险已知：只校验约束，不改数据。回滚：docs/rollback/827_cabinet_tier_full_validate.down.sql。
ALTER TABLE hand_tags VALIDATE CONSTRAINT hand_tags_cabinet_tier_check;
