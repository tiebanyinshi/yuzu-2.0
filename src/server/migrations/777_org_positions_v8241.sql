-- 8.2.41 组织架构的岗位（店主 2026-11-30，docs/V8241_ACCOUNTS.md 第 2、3 节）：
--   ① 新增保安部（只有巡场）与技术支持部（平台上的权限等同超级管理员），挂在总经办下面，各设「负责人」「员工」两个岗位；
--   ② 后台「组织架构」新建过的部门（键 x + 9 个小写字母，WCP RD-04 起建的那时不挂岗位）补上「负责人」「员工」两个岗位与默认的建议权限，
--      与 src/shared/positions.ts 的 CUSTOM_DEFAULTS 逐项一致（tests/org-positions-v8241.test.ts 核对）。以后新建的部门在新建时一起建。
-- 只加行，不改不删已有的岗位、建议权限与账号。
-- 回滚：docs/rollback/777_org_positions_v8241.down.sql（有账号用了这几个岗位时中止）。

-- 已经有人在组织架构里建过叫「保安部」「技术支持部」的部门：那个部门改名加「（自建）」，免得两个部门同名（部门不重名由页面与接口保证，库里没有约束）。
-- 风险已知：只改名字（键、上级、主管、成员都不动），改了的会在交接说明里列出、可以在组织架构里改回别的名字。
UPDATE org_departments SET name = left(name, 36) || '（自建）', version = version + 1
WHERE key ~ '^x[a-z]{9}$' AND lower(btrim(name)) IN ('保安部', '技术支持部');

INSERT INTO org_departments (key, name, sort, parent_key) VALUES
  ('security', '保安部', 160, 'gmo'),
  ('tech', '技术支持部', 170, 'gmo')
ON CONFLICT (key) DO NOTHING;

INSERT INTO position_catalog (key, department, title, level, sort, all_permissions) VALUES
  ('security.lead', 'security', '保安部负责人', 'senior', 290, false),
  ('security.staff', 'security', '保安部员工', 'admin', 300, false),
  -- 技术支持部：与总裁一样固定拥有全部权限，没有建议权限这一说（「分部门岗位职权配置」里不列）
  ('tech.lead', 'tech', '技术支持部负责人', 'super', 310, true),
  ('tech.staff', 'tech', '技术支持部员工', 'super', 320, true)
ON CONFLICT (key) DO NOTHING;

-- 保安部：后台只给负责人看巡场记录；巡场扫码在汤崎 WCP 里按岗位（patrol/core.ts 的 patrolAccess），不靠后台权限
INSERT INTO position_suggestions (position_key, permission) VALUES ('security.lead', 'patrol.read') ON CONFLICT DO NOTHING;

-- 自建部门补岗位：岗位名 = 部门名 + 负责人 / 员工（岗位名最多 40 个字，部门名太长时截短，与 customPositionTitle 一致）
INSERT INTO position_catalog (key, department, title, level, sort, all_permissions)
SELECT d.key || '.lead', d.key, left(d.name, 37) || '负责人', 'senior', 1, false FROM org_departments d
WHERE d.key ~ '^x[a-z]{9}$'
ON CONFLICT (key) DO NOTHING;
INSERT INTO position_catalog (key, department, title, level, sort, all_permissions)
SELECT d.key || '.staff', d.key, left(d.name, 38) || '员工', 'admin', 2, false FROM org_departments d
WHERE d.key ~ '^x[a-z]{9}$'
ON CONFLICT (key) DO NOTHING;

-- 默认的建议权限（CUSTOM_DEFAULTS）：员工只有人人都有的三项；负责人另有审批、本部门员工的账号、排班考勤与带教签核。
-- 只给这次新补的岗位（还没有任何建议权限的）加，已经有的不动
INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, p.permission
FROM position_catalog c
CROSS JOIN unnest(ARRAY['guide.view', 'device.view', 'print.network', 'approval.act', 'staff.dept', 'hr.attendanceDept', 'academy.coach']) AS p (permission)
WHERE c.department ~ '^x[a-z]{9}$' AND c.key LIKE '%.lead'
  AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key)
ON CONFLICT DO NOTHING;
INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, p.permission
FROM position_catalog c
CROSS JOIN unnest(ARRAY['guide.view', 'device.view', 'print.network']) AS p (permission)
WHERE c.department ~ '^x[a-z]{9}$' AND c.key LIKE '%.staff'
  AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key)
ON CONFLICT DO NOTHING;
