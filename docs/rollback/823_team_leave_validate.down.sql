-- 回滚 823_team_leave_validate.sql（8.3.39）：删掉办离场员工的外键索引、按同行组找离场成员的索引（约束随 822 的回滚一起删）；先回滚它，再回滚 822。
DROP INDEX IF EXISTS visits_team_left_by_fk_idx;
DROP INDEX IF EXISTS visits_team_left_open_idx;
DELETE FROM schema_migrations WHERE version = '823_team_leave_validate.sql';
