-- 技师 12.02 对接（店主 2026-12-03 发来《技师排班系统需求沟通会》的「12.02 日对接汇总」，设计见 docs/TECH_V1202.md）：
--   · 整班上下班：technician_status 加「下钟后下牌」（整班下班时还在钟上的，下钟后自动下牌）与「加班」（整班下班时留在牌上的，只管当天）；
--     钟房日志多两类：roll 整班点到（推迟、加班、下钟后下牌、留在牌上这几种不改状态的记这一类）、call 重叫（手动叫号记进钟房日志）。
--   · 员工端休假申请：技师名册绑员工账号（technicians.staff_id），员工在 WCP 提的请假审批通过后同步成这位技师已批准的休假单。
--   · 看技师电话：新权限 technician.phone，按部门的岗位里给前厅、娱乐、康养负责人与总经办（与「超时退技师」同一批）。
-- 风险已知：只加列、放宽钟房日志的类型约束（追加在当时的约束上）、加建议权限，不改已有数据；回滚见 docs/rollback/793_technicians_v1202.down.sql。

-- ── 整班下班：下钟后自动下牌、加班（都只管当天：换了营业日按没有处理） ──
ALTER TABLE technician_status ADD COLUMN off_after_session boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN technician_status.off_after_session IS '下钟后自动下牌（技师 12.02）：整班下班时还在钟上、派了没上的，手上的钟都结束后自动下牌；只对 business_date 那一天有效';
ALTER TABLE technician_status ADD COLUMN overtime boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN technician_status.overtime IS '加班（技师 12.02）：整班下班时记加班、留在牌上；只对 business_date 那一天有效，过了营业日自动没了';

-- 钟房日志多两类：roll 整班点到、call 重叫（追加在当时的约束上，不照固定名单重建）
DO $$
DECLARE
  expression text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint
   WHERE conrelid = 'technician_events'::regclass AND conname = 'technician_events_kind_check';
  IF expression IS NULL THEN
    RAISE EXCEPTION '找不到 technician_events_kind_check 约束';
  END IF;
  ALTER TABLE technician_events DROP CONSTRAINT technician_events_kind_check;
  EXECUTE format('ALTER TABLE technician_events ADD CONSTRAINT technician_events_kind_check CHECK ((%s) OR kind IN (''roll'', ''call'')) NOT VALID', expression);
  ALTER TABLE technician_events VALIDATE CONSTRAINT technician_events_kind_check;
END $$;

-- 整班点到记录按批读（detail->>'roll' 是那一次的操作编号）
CREATE INDEX technician_events_roll_idx ON technician_events (business_date, (detail->>'roll')) WHERE detail ? 'roll';

-- ── 技师绑员工账号：一位员工最多绑一位技师 ──
ALTER TABLE technicians ADD COLUMN staff_id bigint;
ALTER TABLE technicians ADD CONSTRAINT technicians_staff_id_fkey FOREIGN KEY (staff_id) REFERENCES staff (id) NOT VALID;
ALTER TABLE technicians VALIDATE CONSTRAINT technicians_staff_id_fkey;
CREATE UNIQUE INDEX technicians_staff_id_uq ON technicians (staff_id) WHERE staff_id IS NOT NULL;
COMMENT ON COLUMN technicians.staff_id IS '绑定的员工账号（技师 12.02）：这位员工在 WCP 提的请假审批通过后，同步成技师已批准的休假单；员工端看自己的上钟。没绑为空';

-- ── 新权限「看技师电话」：按部门的岗位从 201 起看库里的建议权限 ──
-- 给前厅、娱乐、康养负责人与总经办（与 540 的「超时退技师」同一批）；门店在「分部门岗位职权配置」里删掉了的岗位不加；每个岗位记一条配置日志（只追加）
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": ["technician.phone"], "removed": [], "note": "技师 12.02 新权限「看技师电话」（迁移 793）"}'::jsonb
FROM position_catalog WHERE key IN ('ent.lead', 'front.lead', 'gmo', 'wellness.lead') ORDER BY key;
INSERT INTO position_suggestions (position_key, permission)
SELECT key, 'technician.phone' FROM position_catalog WHERE key IN ('ent.lead', 'front.lead', 'gmo', 'wellness.lead')
ON CONFLICT DO NOTHING;
