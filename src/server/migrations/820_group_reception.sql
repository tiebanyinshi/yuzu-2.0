-- 8.3.38 团队接待（上）：管家套餐、团队预订、按预订分批发牌、负责人签字（店主 2026-12-03《发卡台与收银台优化 PRD》I09 / Package 5；
-- docs/CASHIER_V8326.md 第 29 节）：
--   · 管家套餐 group_packages：管家部预先配好的团队套餐（门票、怎么买单：全挂主手牌 / 部分挂主其余自付、主手牌付哪些、自付哪些、每人参考价）；
--   · 团队预订 group_bookings：管家部录入、批量导入，或发卡台现场新建（walkin）；发牌时按预订分批发、续发，发了几张按来访现数（撤销的不算）；
--   · 来访加 group_booking_id：这位客人是按哪张团队预订发的牌（只在发牌时写，之后不改；退出同行组也照样算这个团的人数）；
--   · 同行组加 group_booking_id、master_visit_id（主手牌）、pay_mode、master_cover_rules：团队的同行组记住按哪张预订、谁是主手牌、怎么买单；
--     这一版只记下来、在页面上标出来，子手牌挂主离场、部分自付分账（8.3.39）与主手牌先离场收预付（8.3.40）照这几列来做；
--   · 负责人电子签字 visit_signatures：只追加；签名存成笔画路径（SVG 的 path 数据，只许 M / L 与数字），不存整段 SVG，页面画的时候自己套外框，
--     不会把客人写进去的标记原样渲染出来。
-- 新表的约束直接写；旧表新加的外键、约束先 NOT VALID，821（不在事务里）再 VALIDATE 并建索引。
-- 发牌照旧走接待发牌（/api/frontdesk/checkins，操作编号类型 checkin），只多带一个 groupBookingId，所以不加操作编号类型。
-- 风险已知：新建三张表；来访、同行组各加几列（都没有默认值或是常量默认值，不重写表）。
-- 回滚：docs/rollback/820_group_reception.down.sql（先执行 821 的）。

CREATE TABLE group_packages (
  id                     bigserial PRIMARY KEY,
  store_id               bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  code                   text NOT NULL CHECK (code ~ '^[A-Za-z0-9_-]{1,16}$'),
  name                   text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 32),
  ticket_type_id         bigint REFERENCES ticket_types (id),
  default_pay_mode       text NOT NULL DEFAULT 'all_master' CHECK (default_pay_mode IN ('all_master', 'partial_self')),
  cover_ticket           boolean NOT NULL DEFAULT true,
  included_item_ids      bigint[] NOT NULL DEFAULT '{}' CHECK (cardinality(included_item_ids) <= 200),
  included_categories    text[] NOT NULL DEFAULT '{}' CHECK (cardinality(included_categories) <= 50),
  self_pay_item_ids      bigint[] NOT NULL DEFAULT '{}' CHECK (cardinality(self_pay_item_ids) <= 200),
  per_person_price_cents bigint CHECK (per_person_price_cents IS NULL OR per_person_price_cents BETWEEN 0 AND 100000000),
  note                   text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  active                 boolean NOT NULL DEFAULT true,
  created_by             bigint NOT NULL REFERENCES staff (id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             bigint NOT NULL REFERENCES staff (id),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE group_packages IS '管家套餐（8.3.38 I09）：管家部预先配好的团队套餐，新建团队预订时选一个带出门票与买单方式；改套餐不影响已建的预订（预订建时抄一份）。金额单位分';
COMMENT ON COLUMN group_packages.store_id IS '门店';
COMMENT ON COLUMN group_packages.code IS '套餐编号（本店唯一，导入预订时按它找套餐）';
COMMENT ON COLUMN group_packages.name IS '套餐名称';
COMMENT ON COLUMN group_packages.ticket_type_id IS '团队客人默认的票种（空 = 发牌时用默认票种）';
COMMENT ON COLUMN group_packages.default_pay_mode IS '默认买单方式：all_master 全部挂主手牌 / partial_self 部分挂主、其余自付';
COMMENT ON COLUMN group_packages.cover_ticket IS '部分自付时：门票由主手牌付';
COMMENT ON COLUMN group_packages.included_item_ids IS '部分自付时：由主手牌付的项目（service_items.id）';
COMMENT ON COLUMN group_packages.included_categories IS '部分自付时：由主手牌付的项目分类（service_items.category）';
COMMENT ON COLUMN group_packages.self_pay_item_ids IS '部分自付时：就算在上面两项里也要自付的项目（service_items.id，优先）';
COMMENT ON COLUMN group_packages.per_person_price_cents IS '每人参考价（只给管家报价参考，结账照账单算）；单位：分';
COMMENT ON COLUMN group_packages.note IS '备注';
COMMENT ON COLUMN group_packages.active IS '停用的不再能选（已建的预订照旧）';
COMMENT ON COLUMN group_packages.created_by IS '建的人';
COMMENT ON COLUMN group_packages.updated_by IS '最后改的人';
CREATE UNIQUE INDEX group_packages_store_code_uq ON group_packages (store_id, code);
CREATE INDEX group_packages_ticket_type_id_fk_idx ON group_packages (ticket_type_id) WHERE ticket_type_id IS NOT NULL;
CREATE INDEX group_packages_created_by_fk_idx ON group_packages (created_by);
CREATE INDEX group_packages_updated_by_fk_idx ON group_packages (updated_by);
CREATE TRIGGER group_packages_no_delete BEFORE DELETE ON group_packages
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_delete();

CREATE TABLE group_bookings (
  id                   bigserial PRIMARY KEY,
  store_id             bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  booking_no           text NOT NULL UNIQUE,
  business_date        date NOT NULL,
  team_name            text NOT NULL CHECK (char_length(btrim(team_name)) BETWEEN 1 AND 32),
  leader_name          text NOT NULL CHECK (char_length(btrim(leader_name)) BETWEEN 1 AND 16),
  leader_phone         text NOT NULL DEFAULT '' CHECK (leader_phone ~ '^[0-9+ -]{0,20}$'),
  expected_count       integer NOT NULL CHECK (expected_count BETWEEN 1 AND 500),
  package_id           bigint REFERENCES group_packages (id),
  ticket_type_id       bigint REFERENCES ticket_types (id),
  pay_mode             text NOT NULL DEFAULT 'all_master' CHECK (pay_mode IN ('all_master', 'partial_self')),
  master_cover_rules   jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(master_cover_rules) = 'object'),
  special_requirements text NOT NULL DEFAULT '' CHECK (char_length(special_requirements) <= 500),
  source               text NOT NULL DEFAULT 'butler' CHECK (source IN ('butler', 'walkin')),
  status               text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'in_progress', 'completed', 'cancelled')),
  visit_group_id       bigint REFERENCES visit_groups (id),
  butler_id            bigint REFERENCES staff (id),
  client_key           uuid NOT NULL UNIQUE,
  request_hash         text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_by           bigint NOT NULL REFERENCES staff (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           bigint NOT NULL REFERENCES staff (id),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  closed_by            bigint REFERENCES staff (id),
  closed_at            timestamptz,
  close_reason         text CHECK (close_reason IS NULL OR char_length(btrim(close_reason)) BETWEEN 2 AND 100),
  CHECK ((status IN ('completed', 'cancelled')) = (closed_by IS NOT NULL AND closed_at IS NOT NULL)),
  CHECK (status <> 'cancelled' OR close_reason IS NOT NULL)
);
COMMENT ON TABLE group_bookings IS '团队预订（8.3.38 I09）：管家部录入 / 导入，或发卡台现场新建；发卡台「团队」页签按它分批发牌、续发，发了几张按来访现数（撤销的不算）。买单方式与主手牌付哪些在建预订时从套餐抄一份，之后改套餐不影响';
COMMENT ON COLUMN group_bookings.store_id IS '门店';
COMMENT ON COLUMN group_bookings.booking_no IS '预订号：TD + 营业日 + 当日流水号';
COMMENT ON COLUMN group_bookings.business_date IS '哪个营业日来（只在这一天能发牌）';
COMMENT ON COLUMN group_bookings.team_name IS '团队名称';
COMMENT ON COLUMN group_bookings.leader_name IS '负责人';
COMMENT ON COLUMN group_bookings.leader_phone IS '负责人电话（可空）';
COMMENT ON COLUMN group_bookings.expected_count IS '预订人数（发牌不能超过；现场多来人先调人数，留原因）';
COMMENT ON COLUMN group_bookings.package_id IS '选的管家套餐（可空）';
COMMENT ON COLUMN group_bookings.ticket_type_id IS '团队客人默认的票种（从套餐抄来，可改；空 = 默认票种）';
COMMENT ON COLUMN group_bookings.pay_mode IS 'all_master 全部挂主手牌 / partial_self 部分挂主、其余自付';
COMMENT ON COLUMN group_bookings.master_cover_rules IS '部分自付时主手牌付哪些：{ coverTicket, includedItemIds, includedCategories, selfPayItemIds }';
COMMENT ON COLUMN group_bookings.special_requirements IS '特殊要求';
COMMENT ON COLUMN group_bookings.source IS 'butler 管家部录入或导入 / walkin 发卡台现场新建';
COMMENT ON COLUMN group_bookings.status IS 'reserved 预订着 / in_progress 发过牌 / completed 结束接待（不再续发）/ cancelled 取消（没发过牌才能取消）';
COMMENT ON COLUMN group_bookings.visit_group_id IS '这个团的同行组（发第一批时建，续发并进这一组）';
COMMENT ON COLUMN group_bookings.butler_id IS '对接的管家（可空）';
COMMENT ON COLUMN group_bookings.client_key IS '新建的操作编号（同一编号重提返回同一张预订）';
COMMENT ON COLUMN group_bookings.request_hash IS '新建时原请求的摘要（SHA-256；导入的一批共用整批的摘要）：同一编号重提时内容不同的拒绝';
COMMENT ON COLUMN group_bookings.created_by IS '建的人';
COMMENT ON COLUMN group_bookings.updated_by IS '最后改的人';
COMMENT ON COLUMN group_bookings.closed_by IS '结束接待或取消的人';
COMMENT ON COLUMN group_bookings.closed_at IS '结束接待或取消的时刻';
COMMENT ON COLUMN group_bookings.close_reason IS '取消的原因（结束接待可不写）';
CREATE INDEX group_bookings_store_date_idx ON group_bookings (store_id, business_date, status);
CREATE INDEX group_bookings_leader_idx ON group_bookings (leader_name);
CREATE INDEX group_bookings_visit_group_id_fk_idx ON group_bookings (visit_group_id) WHERE visit_group_id IS NOT NULL;
CREATE INDEX group_bookings_package_id_fk_idx ON group_bookings (package_id) WHERE package_id IS NOT NULL;
CREATE INDEX group_bookings_ticket_type_id_fk_idx ON group_bookings (ticket_type_id) WHERE ticket_type_id IS NOT NULL;
CREATE INDEX group_bookings_butler_id_fk_idx ON group_bookings (butler_id) WHERE butler_id IS NOT NULL;
CREATE INDEX group_bookings_created_by_fk_idx ON group_bookings (created_by);
CREATE INDEX group_bookings_updated_by_fk_idx ON group_bookings (updated_by);
CREATE INDEX group_bookings_closed_by_fk_idx ON group_bookings (closed_by) WHERE closed_by IS NOT NULL;
CREATE TRIGGER group_bookings_no_delete BEFORE DELETE ON group_bookings
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_delete();

CREATE TABLE visit_signatures (
  id             bigserial PRIMARY KEY,
  store_id       bigint NOT NULL DEFAULT yuzu_store() REFERENCES stores (id),
  target_type    text NOT NULL CHECK (target_type IN ('group_booking', 'group_checkin', 'prepay')),
  target_id      bigint NOT NULL,
  signer_role    text NOT NULL CHECK (signer_role IN ('team_leader', 'payer', 'guest')),
  signer_name    text NOT NULL CHECK (char_length(btrim(signer_name)) BETWEEN 1 AND 16),
  signature_path text NOT NULL CHECK (char_length(signature_path) BETWEEN 8 AND 131072 AND signature_path ~ '^[ML0-9 .]+$'),
  width          integer NOT NULL CHECK (width BETWEEN 50 AND 2000),
  height         integer NOT NULL CHECK (height BETWEEN 30 AND 1000),
  terms_snapshot text NOT NULL CHECK (char_length(terms_snapshot) BETWEEN 1 AND 2000),
  client_key     uuid NOT NULL UNIQUE,
  request_hash   text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  operator_id    bigint NOT NULL REFERENCES staff (id),
  signed_at      timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE visit_signatures IS '电子签字留档（8.3.38 I09）：团队负责人确认预订（以后加预付确认）时在平板上手写的签名；只追加。签名只存笔画路径，页面画时自己套 SVG 外框';
COMMENT ON COLUMN visit_signatures.store_id IS '门店';
COMMENT ON COLUMN visit_signatures.target_type IS 'group_booking 团队预订 / group_checkin 团队某一批发牌 / prepay 预付确认（预留）';
COMMENT ON COLUMN visit_signatures.target_id IS '签的是哪一条（按 target_type：group_bookings.id 等）';
COMMENT ON COLUMN visit_signatures.signer_role IS 'team_leader 团队负责人 / payer 付款人 / guest 客人';
COMMENT ON COLUMN visit_signatures.signer_name IS '签字人';
COMMENT ON COLUMN visit_signatures.signature_path IS '签名的笔画（SVG path 的 d，只有 M、L、数字、空格、小数点）';
COMMENT ON COLUMN visit_signatures.width IS '签字板宽（像素）';
COMMENT ON COLUMN visit_signatures.height IS '签字板高（像素）';
COMMENT ON COLUMN visit_signatures.terms_snapshot IS '签字时给客人看的确认内容（服务端按当时的预订生成）';
COMMENT ON COLUMN visit_signatures.client_key IS '操作编号（同一编号重提返回同一条）';
COMMENT ON COLUMN visit_signatures.request_hash IS '原请求的摘要（SHA-256）：同一编号重提时内容不同的拒绝';
COMMENT ON COLUMN visit_signatures.operator_id IS '经办的员工';
COMMENT ON COLUMN visit_signatures.signed_at IS '签字时刻';
CREATE INDEX visit_signatures_target_idx ON visit_signatures (target_type, target_id);
CREATE INDEX visit_signatures_store_id_fk_idx ON visit_signatures (store_id);
CREATE INDEX visit_signatures_operator_id_fk_idx ON visit_signatures (operator_id);
CREATE TRIGGER visit_signatures_append_only BEFORE UPDATE OR DELETE ON visit_signatures
  FOR EACH ROW EXECUTE FUNCTION yuzu_forbid_mutation();

CREATE INDEX group_packages_store_id_fk_idx ON group_packages (store_id);
CREATE INDEX group_bookings_store_id_fk_idx ON group_bookings (store_id);

-- 来访：按哪张团队预订发的牌
ALTER TABLE visits ADD COLUMN IF NOT EXISTS group_booking_id bigint;
ALTER TABLE visits ADD CONSTRAINT visits_group_booking_id_fkey FOREIGN KEY (group_booking_id) REFERENCES group_bookings (id) NOT VALID;
COMMENT ON COLUMN visits.group_booking_id IS '8.3.38 I09：按哪张团队预订发的牌（只在发牌时写；这个团发了几张按它数，撤销的不算）';

-- 同行组：团队的预订、主手牌、买单方式
ALTER TABLE visit_groups ADD COLUMN IF NOT EXISTS group_booking_id bigint;
ALTER TABLE visit_groups ADD CONSTRAINT visit_groups_group_booking_id_fkey FOREIGN KEY (group_booking_id) REFERENCES group_bookings (id) NOT VALID;
ALTER TABLE visit_groups ADD COLUMN IF NOT EXISTS master_visit_id bigint;
ALTER TABLE visit_groups ADD CONSTRAINT visit_groups_master_visit_id_fkey FOREIGN KEY (master_visit_id) REFERENCES visits (id) NOT VALID;
ALTER TABLE visit_groups ADD COLUMN IF NOT EXISTS pay_mode text NOT NULL DEFAULT 'independent';
ALTER TABLE visit_groups ADD CONSTRAINT visit_groups_pay_mode_check CHECK (pay_mode IN ('independent', 'all_master', 'partial_self')) NOT VALID;
ALTER TABLE visit_groups ADD COLUMN IF NOT EXISTS master_cover_rules jsonb;
ALTER TABLE visit_groups ADD CONSTRAINT visit_groups_team_check
  CHECK ((group_booking_id IS NULL) = (pay_mode = 'independent') AND (group_booking_id IS NULL OR master_visit_id IS NOT NULL)) NOT VALID;
COMMENT ON COLUMN visit_groups.group_booking_id IS '8.3.38 I09：团队的同行组是按哪张团队预订建的（散客的为空）';
COMMENT ON COLUMN visit_groups.master_visit_id IS '8.3.38 I09：团队的主手牌（第一批的第一位）；散客的为空';
COMMENT ON COLUMN visit_groups.pay_mode IS '8.3.38 I09：independent 各自买单（散客的同行组）/ all_master 全部挂主手牌 / partial_self 部分挂主、其余自付（从预订抄来）';
COMMENT ON COLUMN visit_groups.master_cover_rules IS '8.3.38 I09：部分自付时主手牌付哪些（从预订抄来）';

-- ── 新权限「团队预订」group.manage：按部门的岗位从 201 起看库里的建议权限 ──
-- 给前厅负责人与总经办（与 src/shared/positions.ts 的岗位默认一致；值班经理以上的角色、管家部的职务在代码里）；
-- 门店在「分部门岗位职权配置」里删掉了的岗位不加；每个岗位记一条配置日志（只追加），写法同 793
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', key, '{"added": ["group.manage"], "removed": [], "note": "8.3.38 新权限「团队预订」（迁移 820）"}'::jsonb
FROM position_catalog WHERE key IN ('front.lead', 'gmo') ORDER BY key;
INSERT INTO position_suggestions (position_key, permission)
SELECT key, 'group.manage' FROM position_catalog WHERE key IN ('front.lead', 'gmo')
ON CONFLICT DO NOTHING;
