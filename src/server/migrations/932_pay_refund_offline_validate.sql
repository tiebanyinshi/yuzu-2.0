-- 校验 931 加的两条 CHECK 与外键（收银台改版 CX56）。已有的线下已退两列都空，都成立。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/932_pay_refund_offline_validate.down.sql。
ALTER TABLE pay_refunds VALIDATE CONSTRAINT pay_refunds_offline_method_check;
ALTER TABLE pay_refunds VALIDATE CONSTRAINT pay_refunds_offline_shift_check;
ALTER TABLE pay_refunds VALIDATE CONSTRAINT pay_refunds_offline_shift_fk;
