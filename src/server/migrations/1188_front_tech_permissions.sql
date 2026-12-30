-- 前厅部技师板块权限收紧（店主 2026-12-30，docs/POSITIONS_V8118.md 第 8 节）：
--   · 前厅部负责人（front.lead）：移除 technician.dispatch、technician.announce、technician.board、technician.voidLate、technician.phone（保留 booking.technician）；
--   · 前厅部员工（front.staff）：移除 technician.dispatch、technician.announce、technician.board，新增 booking.technician（前厅全员保留/开放「技师预约」，其余技师页面全部移除）；
--   仅记实际新增/移除项到 position_config_log（只追加）；不动个人微调（staff.permission_adjust）、后台岗位调整（settings.position_permissions）、旧岗位规则与其他岗位；不改已有业务数据。
-- 风险已知：仅按店主决定收紧前厅部两个内置岗位的默认建议权限，不影响已有单据、账本与个人微调；回滚见 docs/rollback/1188_front_tech_permissions.down.sql。

WITH spec (position_key, to_add, to_remove) AS (
  VALUES
    ('front.lead',  ARRAY[]::text[], ARRAY['technician.announce', 'technician.board', 'technician.dispatch', 'technician.phone', 'technician.voidLate']),
    ('front.staff', ARRAY['booking.technician'], ARRAY['technician.announce', 'technician.board', 'technician.dispatch'])
),
diff AS (
  SELECT
    c.key AS position_key,
    ARRAY(
      SELECT p FROM unnest(sp.to_add) AS p
      WHERE NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = p)
      ORDER BY p
    ) AS added,
    ARRAY(
      SELECT p FROM unnest(sp.to_remove) AS p
      WHERE EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = p)
      ORDER BY p
    ) AS removed
  FROM position_catalog c
  JOIN spec sp ON sp.position_key = c.key
)
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT
  NULL,
  'suggestions',
  d.position_key,
  jsonb_build_object(
    'added', to_jsonb(d.added),
    'removed', to_jsonb(d.removed),
    'note', '前厅部技师权限收紧：仅保留并向员工开放技师预约，移除钟房播报大屏及超时退技师与看电话（店主 2026-12-30，迁移 1188）'
  )
FROM diff d
WHERE cardinality(d.added) > 0 OR cardinality(d.removed) > 0
ORDER BY d.position_key;

INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, 'booking.technician'
FROM position_catalog c
WHERE c.key = 'front.staff'
ON CONFLICT DO NOTHING;

DELETE FROM position_suggestions s
USING (
  VALUES
    ('front.lead',  'technician.dispatch'),
    ('front.lead',  'technician.announce'),
    ('front.lead',  'technician.board'),
    ('front.lead',  'technician.voidLate'),
    ('front.lead',  'technician.phone'),
    ('front.staff', 'technician.dispatch'),
    ('front.staff', 'technician.announce'),
    ('front.staff', 'technician.board')
) AS r (position_key, permission)
WHERE s.position_key = r.position_key AND s.permission = r.permission;
