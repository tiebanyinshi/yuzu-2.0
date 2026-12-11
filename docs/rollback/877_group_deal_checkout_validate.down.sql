-- 回滚 877_group_deal_checkout_validate.sql（团队套餐第二期）：只校验过约束，没有要撤的东西（约束随 876 的回滚一起改回）；先回滚它，再回滚 876。
DELETE FROM schema_migrations WHERE version = '877_group_deal_checkout_validate.sql';
