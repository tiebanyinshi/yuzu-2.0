-- yuzu:no-transaction
-- 678_cup_label_auto.sql 的外键与 CHECK 校验（三张新表都没有旧数据）。已做过的再跑一遍什么也不做。
-- 风险已知：只校验，不改数据；新表没有旧数据，VALIDATE 不会失败。
-- 回滚：docs/rollback/679_cup_label_auto_validate.down.sql。

ALTER TABLE cup_label_settings VALIDATE CONSTRAINT cup_label_settings_store_id_fkey;
ALTER TABLE cup_label_settings VALIDATE CONSTRAINT cup_label_settings_device_id_fkey;
ALTER TABLE cup_label_settings VALIDATE CONSTRAINT cup_label_settings_updated_by_fkey;
ALTER TABLE cup_label_settings VALIDATE CONSTRAINT cup_label_settings_version_check;

ALTER TABLE cup_label_tickets VALIDATE CONSTRAINT cup_label_tickets_store_id_fkey;
ALTER TABLE cup_label_tickets VALIDATE CONSTRAINT cup_label_tickets_created_by_fkey;
ALTER TABLE cup_label_tickets VALIDATE CONSTRAINT cup_label_tickets_dismissed_by_fkey;
ALTER TABLE cup_label_tickets VALIDATE CONSTRAINT cup_label_tickets_order_no_check;
ALTER TABLE cup_label_tickets VALIDATE CONSTRAINT cup_label_tickets_items_check;
ALTER TABLE cup_label_tickets VALIDATE CONSTRAINT cup_label_tickets_dismissed_check;

ALTER TABLE cup_label_prints VALIDATE CONSTRAINT cup_label_prints_ticket_id_fkey;
ALTER TABLE cup_label_prints VALIDATE CONSTRAINT cup_label_prints_job_id_fkey;
ALTER TABLE cup_label_prints VALIDATE CONSTRAINT cup_label_prints_created_by_fkey;
ALTER TABLE cup_label_prints VALIDATE CONSTRAINT cup_label_prints_reason_check;
