-- 回滚 885_cost_card_daily_board.sql（成本卡每日用品板块给各个部门）：只去掉 885 加的那几个岗位的「成本卡：每日用品」
--   （按 885 记的配置日志找；885 之前在后台就已经加了的岗位 885 没记日志，不动），每个去掉的岗位另记一条配置日志（日志只追加，885 的那几条留着）。
-- 只改岗位建议权限，没有要撤的表或约束；回滚 883 之前先回滚它。
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', s.position_key, '{"added": [], "removed": ["costcard.daily"], "note": "回滚迁移 885（每日用品板块给各个部门）"}'::jsonb
FROM position_suggestions s
WHERE s.permission = 'costcard.daily'
  AND s.position_key IN (SELECT position_key FROM position_config_log WHERE detail ->> 'note' LIKE '%迁移 885）')
ORDER BY s.position_key;
DELETE FROM position_suggestions
WHERE permission = 'costcard.daily'
  AND position_key IN (SELECT position_key FROM position_config_log WHERE detail ->> 'note' LIKE '%迁移 885）');
DELETE FROM schema_migrations WHERE version = '885_cost_card_daily_board.sql';
