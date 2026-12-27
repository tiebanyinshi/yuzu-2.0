-- 回滚 1162_material_import_undo.sql（全部覆盖能退回，docs/ERP_V11.md 第 4.8 节）。先停服务、先备份；先回滚 1163 与之后本线的迁移；只在回到这一版以前的版本时执行。
-- 会丢掉：每次全部覆盖留的底（以后不能再退那几次）和「谁退回过哪次导入」的记录。审计日志里还查得到。
-- 不动的：物料资料、导入记录、操作编号；已经退回的保持退回以后的样子。
BEGIN;
DROP TABLE IF EXISTS material_import_reverts;
DROP TABLE IF EXISTS material_import_snapshots;
DELETE FROM schema_migrations WHERE version = '1162_material_import_undo.sql';
COMMIT;
