-- 回滚 784_canteen_web_retired.sql（8.2.47 柚子饭堂网页停用：清掉饭堂账号的登录会话、网页推送的钥匙与订阅凭证、没用掉的开通码）。
-- 先停服务、先备份。删掉、换成占位的凭证回不来（要的话从迁移前的备份里取）：回到 8.2.46 以后员工重新登录柚子饭堂网页、重新打开饭点提醒即可，
-- 网页推送的钥匙会在第一次用到时重新生成；开通码要管理员在后台「重新开通」。这里只撤掉迁移登记。
BEGIN;
DELETE FROM schema_migrations WHERE version = '784_canteen_web_retired.sql';
COMMIT;
