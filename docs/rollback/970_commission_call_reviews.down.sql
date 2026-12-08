-- 回滚 970_commission_call_reviews.sql：删掉扩钟提成确认表（已经有确认记录时中止：那是门店定过的提成金额，先导出留底再手动处理）。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM commission_call_reviews) THEN
    RAISE EXCEPTION '已经有扩钟提成的确认记录，回滚前请先导出留底';
  END IF;
END $$;
DROP TABLE commission_call_reviews;
DELETE FROM schema_migrations WHERE version = '970_commission_call_reviews.sql';
