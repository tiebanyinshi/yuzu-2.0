-- 回滚 936_stay_prepay_validate.sql：去掉两条部分索引（校验过的约束留着无妨，935 的回滚会去掉），去掉迁移记录。先停服务、先备份。
DROP INDEX IF EXISTS tag_deposits_paid_in_checkout_idx;
DROP INDEX IF EXISTS tag_deposits_pay_tx_idx;
DELETE FROM schema_migrations WHERE version = '936_stay_prepay_validate.sql';
