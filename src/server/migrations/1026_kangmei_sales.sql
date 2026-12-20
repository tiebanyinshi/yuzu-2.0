-- 康美部员工出单项目数据统计与多场景提成计算（店主 2026-12-19 确认方案）：
--   ① kangmei_commission_rule_versions：按门店、只追加保存康美出单多场景提成规则版本（指定项目/分类、项目价格区间、出单项目数分段/跳档阶梯与组合模式）；
--      金额字段在 JSONB 内统一按整数「分」、比例按整数「万分比」（rateBp，100 = 1.00%）。不改历史结账。
--   ② bill_line_sellers：按门店、只追加保存房内「加项目 / 加钟」时独立指定的出单员工号快照（留空默认继承首单 room_registrations.seller_no），
--      与技师侧「提成人 / 扩钟人」（room_credit_marks）完全分离。
--   ③ 岗位建议权限同步：给康美部负责人（kangmei.lead）与总经办（gmo）新增「康美出单统计与导出」（kangmeiSales.read）；
--      绝不授予康美部普通员工（kangmei.staff）。
-- 新表的外键、CHECK 随建表一起建（空表，照 916 / 1018 / 1025 的先例），不另开 VALIDATE。
-- 风险已知：新建两张空表并按岗位增加一条管理层只读统计权限（仅记录实际新增），不改已有业务数据。
-- 回滚：docs/rollback/1026_kangmei_sales.down.sql。

-- ───────────── ① 康美出单提成规则版本（按门店，只追加） ─────────────
CREATE TABLE kangmei_commission_rule_versions (
  id           bigserial PRIMARY KEY,
  store_id     bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  rules        jsonb NOT NULL CHECK (jsonb_typeof(rules) = 'object'),
  effective_at timestamptz NOT NULL DEFAULT now(),
  note         text NOT NULL DEFAULT '' CHECK (char_length(note) <= 100),
  client_key   uuid,
  request_hash text NOT NULL DEFAULT '',
  created_by   bigint REFERENCES staff (id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kangmei_commission_rule_versions_store_eff_idx ON kangmei_commission_rule_versions (store_id, effective_at, id);
CREATE UNIQUE INDEX kangmei_commission_rule_versions_client_key_uq ON kangmei_commission_rule_versions (client_key) WHERE client_key IS NOT NULL;
CREATE TRIGGER kangmei_commission_rule_versions_append_only BEFORE UPDATE OR DELETE ON kangmei_commission_rule_versions FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE kangmei_commission_rule_versions IS '康美部员工出单提成规则版本（店主 2026-12-19）：按门店只追加保存多场景规则（指定项目/分类、价格区间、出单项目数阶梯与组合模式）；rules 内金额字段单位为整数分、比例为单位万分比（rateBp）';
COMMENT ON COLUMN kangmei_commission_rule_versions.store_id IS '规则所属门店（stores.id）';
COMMENT ON COLUMN kangmei_commission_rule_versions.rules IS '结构化规则 JSON（mode、baseKind、volumeCalc、itemRules、categoryRules、priceTiers、volumeTiers 等；金额单位分、比例单位万分比）';
COMMENT ON COLUMN kangmei_commission_rule_versions.effective_at IS '生效时刻（应用时钟）：结账单按结账时刻取当时生效版本，改规则不影响已结账历史';
COMMENT ON COLUMN kangmei_commission_rule_versions.note IS '本次规则修改说明（最多 100 字）';
COMMENT ON COLUMN kangmei_commission_rule_versions.client_key IS '发布规则的操作编号（幂等键）：断网或响应丢失后原样重提可查回原版本，不重复生成版本';
COMMENT ON COLUMN kangmei_commission_rule_versions.request_hash IS '原请求内容 SHA-256 摘要：同一操作编号重提时核对内容一致';
COMMENT ON COLUMN kangmei_commission_rule_versions.created_by IS '发布该版本的员工（staff.id）';

-- ───────────── ② 房内加项目 / 加钟独立出单员（按门店，只追加） ─────────────
CREATE TABLE bill_line_sellers (
  id           bigserial PRIMARY KEY,
  store_id     bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  bill_line_id bigint NOT NULL UNIQUE REFERENCES bill_lines (id),
  seller_no    text NOT NULL CHECK (char_length(btrim(seller_no)) BETWEEN 1 AND 32),
  seller_name  text NOT NULL CHECK (char_length(btrim(seller_name)) BETWEEN 1 AND 32),
  created_by   bigint NOT NULL REFERENCES staff (id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bill_line_sellers_store_seller_idx ON bill_line_sellers (store_id, seller_no, created_at);
CREATE TRIGGER bill_line_sellers_append_only BEFORE UPDATE OR DELETE ON bill_line_sellers FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();
COMMENT ON TABLE bill_line_sellers IS '康美部房内加项目/加钟独立指定出单员（店主 2026-12-19）：仅当加单时显式指定出单员才写入一行，未写则默认继承所属登记单首单开单员；与技师提成人/扩钟人（room_credit_marks）完全独立；不存金额';
COMMENT ON COLUMN bill_line_sellers.bill_line_id IS '关联的消费明细（bill_lines.id，一条明细最多独立指定一次）';
COMMENT ON COLUMN bill_line_sellers.seller_no IS '独立指定的出单员工号或登录名快照';
COMMENT ON COLUMN bill_line_sellers.seller_name IS '独立指定的出单员姓名快照';
COMMENT ON COLUMN bill_line_sellers.created_by IS '记录该条出单员归属的操作人（staff.id）';

-- ───────────── ③ 岗位建议权限同步（仅康美部负责人与总经办，绝不授予普通员工） ─────────────
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', c.key,
  jsonb_build_object('added', '["kangmeiSales.read"]'::jsonb, 'removed', '[]'::jsonb, 'note', '康美部员工出单统计与导出（店主 2026-12-19，迁移 1026）')
FROM position_catalog c
WHERE c.key IN ('kangmei.lead', 'gmo')
  AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = c.key AND s.permission = 'kangmeiSales.read')
ORDER BY c.key;

INSERT INTO position_suggestions (position_key, permission)
SELECT c.key, 'kangmeiSales.read'
FROM position_catalog c
WHERE c.key IN ('kangmei.lead', 'gmo')
ON CONFLICT DO NOTHING;
