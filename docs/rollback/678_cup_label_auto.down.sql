-- 回滚 678_cup_label_auto.sql（水吧下单自动出杯贴）：删掉杯贴标签机设置、要打的杯贴与打印记录三张表。先停服务、先备份；只在回到本版以前的版本时执行。
-- 已经登记过杯贴时中止：打印记录挂着打印任务（device_jobs），先导出核对再手动处理。只配了标签机、还没登记过杯贴的可以直接回滚（设置随表删掉）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cup_label_tickets) OR EXISTS (SELECT 1 FROM cup_label_prints) THEN
    RAISE EXCEPTION '已经登记过自动出的杯贴（cup_label_tickets / cup_label_prints），回滚前请先导出留底';
  END IF;
END $$;
DROP TABLE cup_label_prints;
DROP TABLE cup_label_tickets;
DROP FUNCTION yuzu_cup_label_guard();
DROP TABLE cup_label_settings;
DELETE FROM schema_migrations WHERE version = '678_cup_label_auto.sql';
COMMIT;
