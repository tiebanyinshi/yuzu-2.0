-- 回滚 1190_wallet_pay_proofs_validate.sql：只校验了 1189 的约束，没有结构变更，只去掉迁移记录；回退整项时再执行 1189 的回滚。
DELETE FROM schema_migrations WHERE version = '1190_wallet_pay_proofs_validate.sql';
