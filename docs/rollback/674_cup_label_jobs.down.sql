-- 回滚 674_cup_label_jobs.sql（杯贴由服务器直连标签机）。先停服务、先备份；只在回到本版以前的版本时执行。
-- 已经有杯贴打印任务时中止：旧版本认不得 cup_label 这种打印任务，先导出核对再决定。
-- 约束在当时的表达式上去掉 cup_label 那一项（别的迁移后来追加的种类照旧保留）。
BEGIN;
DO $$
DECLARE def text;
BEGIN
  IF EXISTS (SELECT 1 FROM device_jobs WHERE kind = 'cup_label') THEN
    RAISE EXCEPTION '已经有杯贴的打印任务（device_jobs.kind = cup_label），先导出核对再回滚';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conrelid = 'device_jobs'::regclass AND conname = 'device_jobs_kind_check';
  def := regexp_replace(substring(def FROM '^CHECK \((.*)\)$'), ' OR \(kind = ''cup_label''::text\)', '');
  ALTER TABLE device_jobs DROP CONSTRAINT device_jobs_kind_check;
  EXECUTE format('ALTER TABLE device_jobs ADD CONSTRAINT device_jobs_kind_check CHECK (%s)', def);
END $$;
DELETE FROM schema_migrations WHERE version = '674_cup_label_jobs.sql';
COMMIT;
