-- yuzu:no-transaction
-- 1031_pay_tx_pos.sql 的两条 CHECK 校验（已有的行方式都是 wechat / alipay、新列都空，满足新约束），
-- 再加一条部分唯一索引：同一台 POS 同一时间只能有一笔「支付中」的推单（上一笔没结果，不再推下一笔；docs/ALLINPAY.md 第 7 节）。
-- 风险已知：方式的 CHECK 只放宽、新 CHECK 只管新加的两列，VALIDATE 不会失败；索引只含 pos_desk_no 不空的行（升级时一行都没有），不挡写入。
-- 回滚：docs/rollback/1032_pay_tx_pos_validate.down.sql。

ALTER TABLE pay_transactions VALIDATE CONSTRAINT pay_transactions_provider_check;
ALTER TABLE pay_transactions VALIDATE CONSTRAINT pay_transactions_pos_check;
DROP INDEX CONCURRENTLY IF EXISTS pay_transactions_pos_paying_key;
CREATE UNIQUE INDEX CONCURRENTLY pay_transactions_pos_paying_key ON pay_transactions (pos_desk_no) WHERE status = 'paying' AND pos_desk_no IS NOT NULL;
