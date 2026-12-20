-- 娱乐部开轰趴房、棋牌房这些开单即占用的房（店主 2026-12-18 RF135「只给娱乐部」，docs/CRM_ROOM_FLOW.md 第 71 节）。
-- 给娱乐部负责人、员工的岗位建议权限加「客房入住、退房」（room.operate）；新账号和已有账号登录时都从岗位建议权限计算。
-- 只记实际加上的；后台「岗位权限」另加的、个人微调不动；康美部、总经办不动（总经办按模板本来就有）。
-- 风险已知：按岗位放宽「客房入住、续住、换房、退房、押金、夜审」给娱乐部两个岗位；康美养生、项目安排几页娱乐部照旧进不去（store-sections），接口按权限。
-- 回滚见 docs/rollback/1024_ent_room_operate.down.sql
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', c.key,
  jsonb_build_object('added', '["room.operate"]'::jsonb, 'removed', '[]'::jsonb, 'note', '娱乐部开开单即占用的房（店主 2026-12-18 RF135，迁移 1024）')
FROM position_catalog c
WHERE c.key IN ('ent.lead', 'ent.staff')
  AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = 'room.operate')
ORDER BY c.key;

INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, 'room.operate'
FROM position_catalog c
WHERE c.key IN ('ent.lead', 'ent.staff')
ON CONFLICT DO NOTHING;
