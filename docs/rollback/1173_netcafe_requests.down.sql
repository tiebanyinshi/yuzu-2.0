-- 退回前先停机位联测、备份并核验。已有申请或回执须保留，只回退应用。
BEGIN;
LOCK TABLE netcafe_requests, netcafe_request_ops, netcafe_power_events IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM netcafe_requests) OR EXISTS (SELECT 1 FROM netcafe_request_ops) OR EXISTS (SELECT 1 FROM netcafe_power_events) THEN
    RAISE EXCEPTION '已有网吧联测申请或操作回执，拒绝删除';
  END IF;
END $$;
DROP TABLE netcafe_power_events;
DROP TABLE netcafe_request_ops;
DROP TABLE netcafe_requests;
DELETE FROM schema_migrations WHERE version = '1173_netcafe_requests.sql';
COMMIT;
