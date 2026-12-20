-- 回滚 1026_kangmei_sales.sql（康美部员工出单项目数据统计与多场景提成计算）：
--   ① 撤销迁移 1026 为 kangmei.lead、gmo 新增的 kangmeiSales.read 建议权限（配置日志只追加一条去掉的记录）；
--   ② 删除 bill_line_sellers 与 kangmei_commission_rule_versions 两张新表；
--   ③ 清理 schema_migrations 记录。
-- 先停服务、先备份。

WITH gone AS (
  SELECT s.position_key FROM position_suggestions s
  WHERE s.permission = 'kangmeiSales.read'
    AND EXISTS (
      SELECT 1 FROM position_config_log l
      WHERE l.action = 'suggestions' AND l.position_key = s.position_key
        AND l.detail->>'note' = '康美部员工出单统计与导出（店主 2026-12-19，迁移 1026）'
        AND l.detail->'added' ? 'kangmeiSales.read')
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', g.position_key, jsonb_build_object('added', '[]'::jsonb, 'removed', '["kangmeiSales.read"]'::jsonb, 'note', '回滚迁移 1026')
FROM gone g ORDER BY g.position_key;

DELETE FROM position_suggestions s
WHERE s.permission = 'kangmeiSales.read'
  AND EXISTS (
    SELECT 1 FROM position_config_log l
    WHERE l.action = 'suggestions' AND l.position_key = s.position_key
      AND l.detail->>'note' = '康美部员工出单统计与导出（店主 2026-12-19，迁移 1026）'
      AND l.detail->'added' ? 'kangmeiSales.read');

DROP TABLE IF EXISTS bill_line_sellers;
DROP TABLE IF EXISTS kangmei_commission_rule_versions;
DELETE FROM schema_migrations WHERE version = '1026_kangmei_sales.sql';
