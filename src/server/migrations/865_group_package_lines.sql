-- 1206-10 团队套餐改成一张清单（店主 2026-12-06《1206 需求》第 10 条：「照美团套餐那样：门票 + 项目，各带数量」，数量按每人一份 RE10）：
--   · 套餐加 lines：[{kind: 'ticket' | 'item', refId, tier, name, qty, unitCents}]（门票种类 × 数量、具体项目带档位 × 数量；名字与单价是存的时候
--     价目表上的，单位分）；空 = 1206-10 以前的旧套餐，照旧按 cover_ticket / included_* / self_pay_item_ids 走，重新编辑保存以后变成清单；
--   · 预订、同行组的 master_cover_rules（jsonb）照旧整份抄，清单套餐多一项 lines，不改表。
-- 风险已知：只加一列（可空、没有默认值，不重写表），不加约束、不改已有数据（格式与上限由服务端核对）；回滚见 docs/rollback/865_group_package_lines.down.sql。

ALTER TABLE group_packages ADD COLUMN lines jsonb;
COMMENT ON COLUMN group_packages.lines IS '套餐清单（1206-10）：门票种类 × 数量、具体项目（带档位）× 数量，每人一份，名字与单价（分）是存的时候价目表上的；空 = 旧套餐，照旧按 cover_ticket、included_*、self_pay_item_ids';
