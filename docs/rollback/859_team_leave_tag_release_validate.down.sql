-- 回滚 859_team_leave_tag_release_validate.sql（1205-11）：删掉占位牌的外键索引（约束随 856 的回滚一起删）；先回滚它，再回滚 856。
DROP INDEX IF EXISTS hand_tags_placeholder_of_fk_idx;
DELETE FROM schema_migrations WHERE version = '859_team_leave_tag_release_validate.sql';
