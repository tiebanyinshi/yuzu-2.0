-- 回滚 1032_pay_tx_pos_validate.sql：VALIDATE 不用撤（1031 的回滚会把约束换回原来的）；删掉「一台 POS 一笔支付中」的索引，再删登记。先回滚它，再回滚 1031。
DROP INDEX IF EXISTS pay_transactions_pos_paying_key;
DELETE FROM schema_migrations WHERE version = '1032_pay_tx_pos_validate.sql';
