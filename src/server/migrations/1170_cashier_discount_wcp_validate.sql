-- yuzu:no-transaction
-- 收银台优惠权限重构（1169）：逐行核验两条新增 NOT VALID 的层级 CHECK 约束（不堵读写）。
-- 回滚：docs/rollback/1170_cashier_discount_wcp_validate.down.sql。

ALTER TABLE bill_line_discounts VALIDATE CONSTRAINT bill_line_discounts_tier_check;
ALTER TABLE visit_ticket_adjustments VALIDATE CONSTRAINT visit_ticket_adjustments_tier_check;
