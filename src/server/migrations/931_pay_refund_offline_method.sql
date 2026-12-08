-- 收银台改版 CX56（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 8 节）：扫码收款原路退回失败、改成「线下已退」时必须选退款方式；
-- 现金退的记到所选钱箱的班次（交班的应有现金扣掉这一笔）。旧的线下已退没有方式，两列都空。
-- 风险已知：只加两列可空的列、两条 CHECK 与一个外键（先 NOT VALID，932 再校验），不改已有数据；改写原路退款的守卫，
-- 线下已退以后方式、钱箱、说明都不能再改。回滚：先 docs/rollback/932_pay_refund_offline_validate.down.sql，再 docs/rollback/931_pay_refund_offline_method.down.sql。
ALTER TABLE pay_refunds ADD COLUMN offline_method text, ADD COLUMN offline_shift_id bigint;

ALTER TABLE pay_refunds ADD CONSTRAINT pay_refunds_offline_method_check
  CHECK (offline_method IS NULL OR (status = 'offline' AND offline_method IN ('cash', 'wechat', 'alipay', 'bank_card', 'other'))) NOT VALID;
ALTER TABLE pay_refunds ADD CONSTRAINT pay_refunds_offline_shift_check
  CHECK (offline_shift_id IS NULL OR offline_method = 'cash') NOT VALID;
ALTER TABLE pay_refunds ADD CONSTRAINT pay_refunds_offline_shift_fk FOREIGN KEY (offline_shift_id) REFERENCES shifts (id) NOT VALID;
CREATE INDEX pay_refunds_offline_shift_idx ON pay_refunds (offline_shift_id) WHERE offline_shift_id IS NOT NULL;

COMMENT ON COLUMN pay_refunds.offline_method IS '线下已退时实际怎么退的：cash / wechat / alipay / bank_card / other（CX56）；8.4 以前的线下已退为空';
COMMENT ON COLUMN pay_refunds.offline_shift_id IS '线下已退用现金退时从哪个钱箱的班次拿的钱（交班应有现金扣掉 amount_cents，单位分）';

CREATE OR REPLACE FUNCTION yuzu_pay_refund_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '原路退款记录不能删除' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.tx_id, NEW.out_refund_no, NEW.amount_cents, NEW.reason, NEW.refund_id, NEW.client_key, NEW.staff_id, NEW.created_at)
       IS DISTINCT FROM (OLD.tx_id, OLD.out_refund_no, OLD.amount_cents, OLD.reason, OLD.refund_id, OLD.client_key, OLD.staff_id, OLD.created_at) THEN
    RAISE EXCEPTION '原路退款的单号、金额、原因不能改' USING ERRCODE = 'P0001';
  END IF;
  -- pending → done / failed；failed → pending（重试）/ offline（线下已退）；done、offline 不再变
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status IN ('done', 'failed'))
       OR (OLD.status = 'failed' AND NEW.status IN ('pending', 'offline'))) THEN
    RAISE EXCEPTION '原路退款的状态不能这样改（%→%）', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  -- CX56：线下已退以后怎么退的、从哪个钱箱退的、说明都不再改
  IF OLD.status = 'offline' AND (NEW.offline_method, NEW.offline_shift_id, NEW.offline_note)
       IS DISTINCT FROM (OLD.offline_method, OLD.offline_shift_id, OLD.offline_note) THEN
    RAISE EXCEPTION '线下已退的方式、钱箱与说明不能改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
