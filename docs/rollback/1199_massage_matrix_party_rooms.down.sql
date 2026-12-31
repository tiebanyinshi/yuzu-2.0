-- 回滚 1199_massage_matrix_party_rooms.sql：先停服务、先备份。
-- 补上的「项目与房间」列留着不删：旧版本读的是同一份设置，留着只是这些房能排项目；删掉就又一个都排不进去。
-- 不想要的列，回滚前后都可以在后台「房间 → 项目与房间」去掉勾。
DELETE FROM schema_migrations WHERE version = '1199_massage_matrix_party_rooms.sql';
