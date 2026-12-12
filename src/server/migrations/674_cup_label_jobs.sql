-- 杯贴由服务器直连标签机（店主 2026-12-12，docs/HARDWARE.md 第 11.3 节）：水吧打杯贴可以由服务器直接发到后台登记的标签打印机，
-- 打印任务（device_jobs）多一种 cup_label。在当时的表达式上追加（写法同 900），不照旧名单重建，先 NOT VALID，675 再单独 VALIDATE。
-- 风险已知：换一条 CHECK，不建表、不改已有的行。回滚：docs/rollback/675_cup_label_jobs_validate.down.sql、docs/rollback/674_cup_label_jobs.down.sql。
DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid = 'device_jobs'::regclass AND conname = 'device_jobs_kind_check';
  ALTER TABLE device_jobs DROP CONSTRAINT device_jobs_kind_check;
  EXECUTE format('ALTER TABLE device_jobs ADD CONSTRAINT device_jobs_kind_check CHECK ((%s) OR kind = %L) NOT VALID',
                 substring(def FROM '^CHECK \((.*)\)$'), 'cup_label');
END $$;
