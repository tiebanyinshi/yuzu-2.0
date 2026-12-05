-- 8.3.79 收银台抢救 · 库结构补漏（docs/CASHIER_RESCUE.md 第 3.6 节，照 docs/DB_REVIEW_V8147.md 的做法查 visit_*、checkout*、tag_deposits、bill_lines）：
--   · 外键索引、表注释、NOT VALID：这几组表都已齐（指向员工、门店的外键照评估报告不补索引；checkout_payments_other_note_check 有意 NOT VALID）；
--   · 金额列缺单位注释的 10 列补上「分」；
--   · 改票种记录 visit_ticket_changes 的两档票价没有 >= 0 的约束（来访 visits 上同样的两列有）：补上，先 NOT VALID，829 再 VALIDATE。
-- 风险已知：只加注释与一条 CHECK（NOT VALID 不扫旧行，只拦新写入），不改数据；回滚见 docs/rollback/828_cashier_schema_gaps.down.sql（先执行 829 的）。

COMMENT ON COLUMN bill_lines.unit_price IS '单价（分）';
COMMENT ON COLUMN bill_lines.amount IS '金额（分）= 单价 × 数量';
COMMENT ON COLUMN checkout_bills.ticket_amount IS '这张账单结账时的门票金额（分）；桌台账单为空';
COMMENT ON COLUMN checkout_items.amount IS '这一行的金额（分），优惠前';
COMMENT ON COLUMN checkout_payments.amount IS '这一笔收款计入结账的金额（分）；外币另见 fx_* 几列';
COMMENT ON COLUMN checkouts.paid_amount IS '收款合计（分），等于账单合计 total_amount';
COMMENT ON COLUMN visits.ticket_price_12h IS '入场时锁定的门票 12 小时价（分）；没选票种为空';
COMMENT ON COLUMN visits.ticket_price_24h IS '入场时锁定的门票 24 小时价（分）；没选票种为空';
COMMENT ON COLUMN visit_ticket_changes.price_12h IS '改成的票种的 12 小时价（分）';
COMMENT ON COLUMN visit_ticket_changes.price_24h IS '改成的票种的 24 小时价（分）';

ALTER TABLE visit_ticket_changes ADD CONSTRAINT visit_ticket_changes_prices_check CHECK (price_12h >= 0 AND price_24h >= 0) NOT VALID;
