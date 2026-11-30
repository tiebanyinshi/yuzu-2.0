-- 8.2.44 WCP 应用工作台第 2 批（店主 2026-11-30，docs/V8244_WCP_APP_PERMS.md）：柚子饭堂的职责改按 WCP 岗位给。
--   「食堂负责人还厨师的职责啥的全部去除，会由出品部的成员获得职责」「出品部……可以改菜单」「信箱人事来回」：
--   新权限 canteen.menu（改菜单）、canteen.checkin（核餐）给出品部负责人、员工；canteen.mailbox（柚子信箱）给人力行政部负责人、员工；
--   总经办按「各列都开」的规则三项都有。与 src/shared/positions.ts 的 POSITION_DEFAULTS 逐项一致（tests/position-catalog.test.ts 核对）。
-- 只加行（建议权限与日志），不改不删已有的岗位、建议权限与账号。回滚：docs/rollback/781_canteen_duties_v8244.down.sql。

INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": ["canteen.menu", "canteen.checkin"], "removed": [], "note": "8.2.44 柚子饭堂改菜单、核餐给出品部（迁移 781）"}'::jsonb
FROM position_catalog WHERE key IN ('kitchen.lead', 'kitchen.staff') ORDER BY key;
INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, p.permission FROM position_catalog c CROSS JOIN unnest(ARRAY['canteen.menu', 'canteen.checkin']) AS p (permission)
WHERE c.key IN ('kitchen.lead', 'kitchen.staff')
ON CONFLICT DO NOTHING;

INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": ["canteen.mailbox"], "removed": [], "note": "8.2.44 柚子信箱给人力行政部（迁移 781）"}'::jsonb
FROM position_catalog WHERE key IN ('hr.lead', 'hr.staff') ORDER BY key;
INSERT INTO position_suggestions (position_key, permission)
SELECT key, 'canteen.mailbox' FROM position_catalog WHERE key IN ('hr.lead', 'hr.staff')
ON CONFLICT DO NOTHING;

INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": ["canteen.menu", "canteen.checkin", "canteen.mailbox"], "removed": [], "note": "8.2.44 柚子饭堂三项新权限（总经办各列都开，迁移 781）"}'::jsonb
FROM position_catalog WHERE key = 'gmo';
INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, p.permission FROM position_catalog c CROSS JOIN unnest(ARRAY['canteen.menu', 'canteen.checkin', 'canteen.mailbox']) AS p (permission)
WHERE c.key = 'gmo'
ON CONFLICT DO NOTHING;

-- 人事管员工账号与岗位权限（店主 2026-11-30「人事要给员工账号管理和岗位权限」）：人力行政部负责人加「管理员工账号」（staff.manage，
-- 8.2.44 起不再只属于总裁）与新的「岗位权限」（positions.manage，只管按岗位调权限，不含其他经营规则）。
-- 开、改、重置密码、办离职碰到总裁与技术支持部的账号照旧只有总裁能做（staff.ts / org.ts 的 isTopAccount）。
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": ["staff.manage", "positions.manage"], "removed": [], "note": "8.2.44 人事管员工账号与岗位权限（迁移 781）"}'::jsonb
FROM position_catalog WHERE key = 'hr.lead';
INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, p.permission FROM position_catalog c CROSS JOIN unnest(ARRAY['staff.manage', 'positions.manage']) AS p (permission)
WHERE c.key = 'hr.lead'
ON CONFLICT DO NOTHING;
