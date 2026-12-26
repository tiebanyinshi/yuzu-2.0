-- 回滚 1151_canteen_warehouse.sql（「员工食堂」单独一个小仓，docs/DEPT_ORG.md 第 6 节）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 升级没有改结构：补的「员工食堂」部门、小仓、里面的库存和单据都留着，旧版本照旧能用（部门档案里标「不在组织架构里」）；食堂部门的设置旧版本也认。
-- 不要这个小仓的，先退库或盘点到 0，再在「部门档案」里停用。
BEGIN;
DELETE FROM schema_migrations WHERE version = '1151_canteen_warehouse.sql';
COMMIT;
