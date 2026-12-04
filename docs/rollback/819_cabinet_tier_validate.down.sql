-- 回滚 819_cabinet_tier_validate.sql（8.3.36）：删掉手牌板取空闲时长用的来访索引（约束随 818 的回滚一起删）；先回滚它，再回滚 818。
DROP INDEX IF EXISTS visits_tag_closed_idx;
DELETE FROM schema_migrations WHERE version = '819_cabinet_tier_validate.sql';
