-- 部门每月使用成本（店主 2026-12-25 DA8、DA9、DA21–DA24，docs/DEPT_ASSETS.md 第 3.2 节）：
--   ① virtual_assets.planned_months：长期有效的虚拟资产打算用几个月，填了按天摊，不填全算在购买那天；
--   ② asset_cards.useful_months：设备按几个月摊，空 = 默认 36；
--   ③ 新权限「看全部部门的使用成本」（deptCost.read）给总经办、财务部负责人；外联部负责人去掉「看成本」（inventory.cost），采购价照旧由「编制与提交采购单」看。
--      部门主管看自己部门不用权限，按部门档案里的主管认。岗位的改动各记一条配置日志。
-- 报表只读现有的库存流水、虚拟资产变动记录与资产卡片，不加账。CHECK 先 NOT VALID，1102 再校验。
-- 风险已知：两张表各加一个可空列，不改已有数据；岗位已经有了的不重复加，后台按岗位另加的调整与个人微调不动。
-- 回滚：先 docs/rollback/1102_dept_cost_validate.down.sql，再 docs/rollback/1101_dept_cost.down.sql。

ALTER TABLE virtual_assets ADD COLUMN planned_months integer;
ALTER TABLE virtual_assets ADD CONSTRAINT virtual_assets_planned_months_check CHECK (planned_months IS NULL OR planned_months BETWEEN 1 AND 120) NOT VALID;
COMMENT ON COLUMN virtual_assets.planned_months IS '长期有效的打算用几个月：每月使用成本按这么久分摊；空 = 全算在购买那天。有到期日的不看它';
ALTER TABLE asset_cards ADD COLUMN useful_months integer;
ALTER TABLE asset_cards ADD CONSTRAINT asset_cards_useful_months_check CHECK (useful_months IS NULL OR useful_months BETWEEN 1 AND 600) NOT VALID;
COMMENT ON COLUMN asset_cards.useful_months IS '设备按几个月分摊（每月使用成本里单列，不进合计）；空 = 默认 36 个月';

WITH effective AS (
  SELECT v.position_key, v.permission, v.op
  FROM (VALUES ('gmo', 'deptCost.read', 'add'), ('finance.lead', 'deptCost.read', 'add'), ('outreach.lead', 'inventory.cost', 'remove')) AS v (position_key, permission, op)
  JOIN position_catalog c ON c.key = v.position_key
  WHERE (v.op = 'add') <> EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = v.position_key AND s.permission = v.permission)
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', e.position_key,
       jsonb_build_object('added', coalesce(jsonb_agg(e.permission) FILTER (WHERE e.op = 'add'), '[]'::jsonb),
                          'removed', coalesce(jsonb_agg(e.permission) FILTER (WHERE e.op = 'remove'), '[]'::jsonb),
                          'note', '各部门的使用成本：总经办、财务部负责人看全部，外联部负责人改成只看采购价（店主 2026-12-25，迁移 1101）')
FROM effective e GROUP BY e.position_key ORDER BY e.position_key COLLATE "C";
INSERT INTO position_suggestions (position_key, permission)
SELECT l.position_key, a.permission FROM position_config_log l CROSS JOIN LATERAL jsonb_array_elements_text(l.detail->'added') AS a (permission)
WHERE l.action = 'suggestions' AND l.detail->>'note' LIKE '%（店主 2026-12-25，迁移 1101）'
ON CONFLICT DO NOTHING;
DELETE FROM position_suggestions s USING position_config_log l CROSS JOIN LATERAL jsonb_array_elements_text(l.detail->'removed') AS r (permission)
WHERE l.action = 'suggestions' AND l.detail->>'note' LIKE '%（店主 2026-12-25，迁移 1101）' AND s.position_key = l.position_key AND s.permission = r.permission;
