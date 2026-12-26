-- 各部门的负责人与员工默认都能提申购（店主 2026-12-25，DA18，docs/DEPT_ASSETS.md 第 7 节）：「提部门采购需求单」（request.create）只能给自己部门提。
--   · 与「本部门小仓」（699）同一批：表 3 的 13 个部门与自建部门的「负责人」「员工」两个岗位都给；总经办、人力行政部等原来就有的不重复加；技术支持部本来全有；
--   · 保安部（店主定过只有巡场）、客服部没有小仓，照 699 的先例不加，要给在「岗位权限」里开；
--   · 库管（finance.keeper）不加：他管发货，不替部门提。
-- 照 699 的写法：先写配置日志、再按日志里的 added 加，回滚照同一条日志撤回，不碰超级管理员自己加过的。
-- 「岗位权限」里单独关过的（settings.position_permissions）与个人微调不在这里改。
-- 风险已知：只加岗位的建议权限，不改员工档案与业务数据。
-- 回滚：docs/rollback/1119_request_create_positions.down.sql。

INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', c.key,
  jsonb_build_object('added', '["request.create"]'::jsonb, 'removed', '[]'::jsonb, 'note', '各部门负责人与员工都能提申购（店主 2026-12-25，DA18，迁移 1119）')
FROM position_catalog c
WHERE (c.key ~ '^(hr|front|male|female|ent|dining|kangmei|kitchen|wellness|eng|finance|outreach|vip)\.(lead|staff)$' OR c.key ~ '^x[a-z]{9}\.(lead|staff)$')
  AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = 'request.create')
ORDER BY c.key COLLATE "C";

INSERT INTO position_suggestions (position_key, permission)
SELECT l.position_key, 'request.create'
FROM position_config_log l
WHERE l.action = 'suggestions' AND l.detail->>'note' = '各部门负责人与员工都能提申购（店主 2026-12-25，DA18，迁移 1119）'
ON CONFLICT DO NOTHING;
