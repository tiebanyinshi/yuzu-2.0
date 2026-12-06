-- yuzu:no-transaction
-- 餐厅第 1 批接 900：单独 VALIDATE 900 加的档口打印机外键与打印任务种类（900 那一批先提交、放掉强锁）。已做过的再跑一遍什么也不做。
-- 索引不用 CONCURRENTLY（同 801 的说明：升级用例整份执行迁移文件）；出品单一天几百行，建索引时下单只等一瞬间。
-- 风险已知：只校验、建一个索引，不改数据。回滚：docs/rollback/901_kitchen_tickets_validate.down.sql。
ALTER TABLE kitchen_stations VALIDATE CONSTRAINT kitchen_stations_printer_device_fk;
ALTER TABLE device_jobs VALIDATE CONSTRAINT device_jobs_kind_check;
-- 厨房单打的时候按出品单号现读出品单：给出品单号建索引
CREATE INDEX IF NOT EXISTS kitchen_items_order_no_idx ON kitchen_items (order_no);
