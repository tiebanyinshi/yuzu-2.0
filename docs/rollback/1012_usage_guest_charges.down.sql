-- 回滚 1012_usage_guest_charges.sql：去掉按段的 guest_id，主键换回 (usage_id, kind)。
-- 已经有按段记的房费（guest_id 不为空）时中止：一张使用单有了几条房费，换不回原来的主键，先确认怎么处理。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM space_usage_charges WHERE guest_id IS NOT NULL) THEN
    RAISE EXCEPTION '已经有按人按小时按段记的房费，不能回滚';
  END IF;
END $$;
DROP INDEX space_usage_charges_guest_kind_uq;
DROP INDEX space_usage_charges_usage_kind_uq;
DROP INDEX space_usage_charges_usage_id_idx;
ALTER TABLE space_usage_charges DROP CONSTRAINT space_usage_charges_pkey;
ALTER TABLE space_usage_charges ADD CONSTRAINT space_usage_charges_pkey PRIMARY KEY (usage_id, kind);
ALTER TABLE space_usage_charges ADD CONSTRAINT space_usage_charges_line_id_key UNIQUE (line_id);
ALTER TABLE space_usage_charges DROP COLUMN guest_id;
DELETE FROM schema_migrations WHERE version = '1012_usage_guest_charges.sql';
