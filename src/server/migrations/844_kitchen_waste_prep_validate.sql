-- yuzu:no-transaction
-- 8.4.2 接 843：单独 VALIDATE 843 在扣料事件、批次上换的四条约束（843 那一批先提交、放掉强锁；校验只拿 SHARE UPDATE EXCLUSIVE）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据。回滚：docs/rollback/844_kitchen_waste_prep_validate.down.sql。
ALTER TABLE stock_usage_events VALIDATE CONSTRAINT stock_usage_events_kind_check;
ALTER TABLE stock_usage_events VALIDATE CONSTRAINT stock_usage_events_source_check;
ALTER TABLE stock_usage_events VALIDATE CONSTRAINT stock_usage_events_item_check;
ALTER TABLE stock_usage_batches VALIDATE CONSTRAINT stock_usage_batches_kind_check;
