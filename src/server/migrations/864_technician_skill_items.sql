-- 1206-04 技师「能做的项目」按单个项目勾选（店主 2026-12-06《1206 需求》第 4 条：「能做的项目按照单个项目匹配，如：单独勾选 SPA 项目中的
-- 瑞典舒压全身按摩」）：
--   · 技师加「单独勾的项目」skill_item_ids（service_items.id 的数组），默认空；原来的 skills（整类都做）照旧；
--   · 两样都空 = 全部需要技师的项目都能做（与升级前一样）；限定了的：项目在整类里、或单独勾了才派得到。
-- 风险已知：只加一列（有默认值，不重写表），不加约束、不改已有数据（个数上限由服务端核对）；回滚见 docs/rollback/864_technician_skill_items.down.sql。

ALTER TABLE technicians ADD COLUMN skill_item_ids bigint[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN technicians.skill_item_ids IS '单独勾的能做的项目（1206-04，service_items.id）：只做某一类里的这几个；整类都做的记在 skills。skills 与这一列都空 = 全部需要技师的项目都能做';
