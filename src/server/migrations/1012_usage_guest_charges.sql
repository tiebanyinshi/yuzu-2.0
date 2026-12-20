-- 房间价格表第 5 批 5e-3b-2（店主 2026-12-17 JG44，docs/ROOM_PRICE_TABLE.md 第 4.5 节）：电竞房、拼豆房按人按小时，每位客人那份记在自己的手牌上。
-- 原来一张使用单一条房费（主键 usage_id + kind），合成一行挂付费人；改成每张手牌一段一条：
--   ① space_usage_charges 加可空的 guest_id：这条房费是 space_usage_guests 的哪一段（按人按小时的才写；别的使用单照旧为空）；
--   ② 主键换成本来就唯一、非空的 line_id（先建唯一索引再 ADD PRIMARY KEY USING INDEX，不重写表；原来 line_id 的唯一约束随之去掉，主键管唯一）；
--      原来的「一张使用单一种一条」改成部分唯一索引（guest_id 为空的），按段的每一段一条房费另加一条部分唯一索引。
-- 外键先 NOT VALID，1013 再 VALIDATE；外键建索引。
-- 风险已知：只加一列可空列、换主键（同一组唯一约束的另一种写法）、加两条部分唯一索引，不改已有数据（已有的行 guest_id 都为空、(usage_id, kind) 本来就唯一）。
-- 回滚：先 docs/rollback/1013_usage_guest_charges_validate.down.sql，再 docs/rollback/1012_usage_guest_charges.down.sql。
ALTER TABLE space_usage_charges ADD COLUMN guest_id bigint;
ALTER TABLE space_usage_charges ADD CONSTRAINT space_usage_charges_guest_id_fkey FOREIGN KEY (guest_id) REFERENCES space_usage_guests (id) NOT VALID;
CREATE UNIQUE INDEX space_usage_charges_line_pk_idx ON space_usage_charges (line_id);
ALTER TABLE space_usage_charges DROP CONSTRAINT space_usage_charges_pkey;
ALTER TABLE space_usage_charges ADD CONSTRAINT space_usage_charges_pkey PRIMARY KEY USING INDEX space_usage_charges_line_pk_idx;
ALTER TABLE space_usage_charges DROP CONSTRAINT space_usage_charges_line_id_key;
CREATE UNIQUE INDEX space_usage_charges_usage_kind_uq ON space_usage_charges (usage_id, kind) WHERE guest_id IS NULL;
CREATE UNIQUE INDEX space_usage_charges_guest_kind_uq ON space_usage_charges (guest_id, kind) WHERE guest_id IS NOT NULL;
CREATE INDEX space_usage_charges_usage_id_idx ON space_usage_charges (usage_id);
COMMENT ON COLUMN space_usage_charges.guest_id IS '按人按小时（5e-3b-2，JG44）：这条房费是哪张手牌的哪一段（space_usage_guests）；带门票的记在他自己的手牌账单上，没门票的挂付费人。别的使用单为空（一张使用单一种一条）';
