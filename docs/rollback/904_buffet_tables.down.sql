-- 回滚 904_buffet_tables.sql（餐厅第 3 批：自助桌、平板只填桌号的单）。先停服务、先备份；只在回到 902、903、908、909 的版本时执行。
-- 已经有平板只填桌号的单（emenu_orders.table_session_id 有值）时中止：那几单在旧版本里没有手牌，visit_id 恢复不了 NOT NULL。
-- 已经开过的自助桌回滚后当普通开台：还开着的要到收银台结账（菜照价记着，自助折扣在单项打折表里，旧版本的桌台结账不算单项折扣），请先把自助桌都清台再回滚。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM emenu_orders WHERE table_session_id IS NOT NULL) THEN
    RAISE EXCEPTION '已经有平板只填桌号的单，不能回滚 904（旧版本的点餐单必须有手牌）';
  END IF;
  IF EXISTS (SELECT 1 FROM table_sessions WHERE kind = 'buffet' AND status = 'open') THEN
    RAISE EXCEPTION '还有开着的自助桌，请先清台再回滚 904';
  END IF;
END $$;
CREATE OR REPLACE FUNCTION yuzu_table_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '开台记录禁止删除' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.id, NEW.session_no, NEW.bill_id, NEW.business_date, NEW.opened_at, NEW.opened_by, NEW.open_key)
     IS DISTINCT FROM (OLD.id, OLD.session_no, OLD.bill_id, OLD.business_date, OLD.opened_at, OLD.opened_by, OLD.open_key) THEN
    RAISE EXCEPTION '开台编号与开台信息不可修改' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'settled' AND NEW.status = 'open' AND NEW.closed_at IS NULL AND NEW.closed_by IS NULL
     AND (NEW.table_id, NEW.guests, NEW.guest_label, NEW.member_id) IS NOT DISTINCT FROM (OLD.table_id, OLD.guests, OLD.guest_label, OLD.member_id)
     AND current_setting('yuzu.reopen', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION '已结账或已撤台的开台不可修改' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE emenu_orders DROP COLUMN placed_at;
DROP INDEX emenu_orders_table_session_idx;
ALTER TABLE emenu_orders DROP CONSTRAINT emenu_orders_owner_check;
ALTER TABLE emenu_orders DROP CONSTRAINT emenu_orders_table_session_id_fkey;
ALTER TABLE emenu_orders DROP COLUMN table_session_id;
ALTER TABLE emenu_orders ALTER COLUMN visit_id SET NOT NULL;
-- visit_id 是 904 以前就有的列，904 给它加的注释要还原成没有（drop 掉的列注释跟着没了）
COMMENT ON COLUMN emenu_orders.visit_id IS NULL;
ALTER TABLE table_sessions DROP CONSTRAINT table_sessions_kind_check;
ALTER TABLE table_sessions DROP COLUMN kind;
DELETE FROM schema_migrations WHERE version = '904_buffet_tables.sql';
COMMIT;
