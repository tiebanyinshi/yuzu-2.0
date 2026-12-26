-- 回滚 1096_usage_guests_comment.sql：space_usage_guests 的注释写回 1009 的原文。只动注释。
COMMENT ON TABLE space_usage_guests IS '按人按小时的使用单（电竞房、拼豆房，5e-3b）里每张手牌的一段：从登记起算、移出停；房费按人一段一行挂付费人的账单（金额在明细上，这里不存金额）';
DELETE FROM schema_migrations WHERE version = '1096_usage_guests_comment.sql';
