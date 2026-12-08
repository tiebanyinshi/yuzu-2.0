-- 回滚 963_gf_authz_v2_validate.sql（业财法 V2.0 第 1 批）：只校验过约束，没有要撤的东西（约束随 962 的回滚一起删）；先回滚它，再回滚 962。
DELETE FROM schema_migrations WHERE version = '963_gf_authz_v2_validate.sql';
