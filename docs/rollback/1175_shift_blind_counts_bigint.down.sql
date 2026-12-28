-- 回滚 1175_shift_blind_counts_bigint.sql：仅在不存在超 int4 上限的实点现金记录时退回 integer。

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM shift_blind_counts WHERE counted_cash > 2147483647) THEN
    RAISE EXCEPTION 'shift_blind_counts 已有超过 int4 上限的实点现金记录，拒绝回滚 1175';
  END IF;
END $$;

ALTER TABLE shift_blind_counts
  ALTER COLUMN counted_cash TYPE integer;

COMMENT ON COLUMN shift_blind_counts.counted_cash IS '提交的实点现金（分）';

DELETE FROM schema_migrations WHERE version = '1175_shift_blind_counts_bigint.sql';
