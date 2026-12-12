-- 回滚 875_group_deal_price_validate.sql（团队套餐每人优惠价与预订总价确认单 第一期）：只校验过约束，没有要撤的东西（约束随 874 的回滚一起删）；先回滚它，再回滚 874。
DELETE FROM schema_migrations WHERE version = '875_group_deal_price_validate.sql';
