-- 退储值审批锁住的批（docs/WALLET_LOTS.md 第 6 节）：wallet_lots.hold_request_id（1127 建的列）指到退储值申请单（1131）。
-- 外键先 NOT VALID，1134 再 VALIDATE；索引 1127 已经建好。
-- 风险已知：只加一条外键，不改已有数据；还没有申请单，这一列都是空的。
-- 回滚：先 docs/rollback/1134_wallet_lots_hold_validate.down.sql，再 docs/rollback/1133_wallet_lots_hold.down.sql。
ALTER TABLE wallet_lots ADD CONSTRAINT wallet_lots_hold_request_id_fkey FOREIGN KEY (hold_request_id) REFERENCES wallet_refund_requests (id) NOT VALID;
