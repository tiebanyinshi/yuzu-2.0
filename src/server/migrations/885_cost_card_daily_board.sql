-- 成本卡「每日用品」板块给各个部门（店主 2026-12-10「cc17 每日用品板块给各个部门」，docs/PENDING_DECISIONS.md CC17，docs/COST_CARDS.md 第 10.2 节）：
--   人力行政、前厅、男宾、女宾、娱乐、餐饮、康美、出品、保健、工程、财务、大客户 12 个部门的负责人与员工岗位，
--   建议权限里还没有「成本卡：每日用品」（costcard.daily）的加上，每个加了的岗位记一条配置日志（只追加）。
--   外联部照店主 2026-12-09「外联部能看到的板块就是 demo 里面的供应链你可以看到的板块」只有填单换价，不加；
--   保安部只管巡场、技术支持部本来就是全部权限、总经办 883 已经有、客服部（912，2026-12-09 新建，权限按 KF7 只做差评评查）都不动；
--   自建部门不动（这几个要给，在后台「岗位权限」里加）。
--   后台岗位 / 角色权限的调整与个人微调不动：哪个岗位或哪个人原来「去掉」了每日用品，照旧去掉。
-- 风险已知：只给 24 个岗位的建议权限加一项（只多不少，不删别的）；已经有的不重复加、不重复记日志。
-- 回滚：docs/rollback/885_cost_card_daily_board.down.sql（只去掉 885 加的那几个岗位的）。

INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', c.key, '{"added": ["costcard.daily"], "removed": [], "note": "成本卡每日用品板块给各个部门（店主 2026-12-10，迁移 885）"}'::jsonb
FROM position_catalog c
WHERE c.key IN (
    'hr.lead', 'hr.staff', 'front.lead', 'front.staff', 'male.lead', 'male.staff', 'female.lead', 'female.staff', 'ent.lead', 'ent.staff',
    'dining.lead', 'dining.staff', 'kangmei.lead', 'kangmei.staff', 'kitchen.lead', 'kitchen.staff', 'wellness.lead', 'wellness.staff',
    'eng.lead', 'eng.staff', 'finance.lead', 'finance.staff', 'vip.lead', 'vip.staff')
  AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = 'costcard.daily')
ORDER BY c.key;

INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, 'costcard.daily' FROM position_catalog c
WHERE c.key IN (
    'hr.lead', 'hr.staff', 'front.lead', 'front.staff', 'male.lead', 'male.staff', 'female.lead', 'female.staff', 'ent.lead', 'ent.staff',
    'dining.lead', 'dining.staff', 'kangmei.lead', 'kangmei.staff', 'kitchen.lead', 'kitchen.staff', 'wellness.lead', 'wellness.staff',
    'eng.lead', 'eng.staff', 'finance.lead', 'finance.staff', 'vip.lead', 'vip.staff')
ON CONFLICT DO NOTHING;
