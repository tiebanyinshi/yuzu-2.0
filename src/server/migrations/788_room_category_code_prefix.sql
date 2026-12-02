-- 8.3.11 房型的「房间编号开头字母」（店主 2026-12-02：房态中心的房间配置要能批量建房间、给房间一个开头字母）：
-- 房型上记一个 1–4 个大写字母的开头，后台「批量建房间」默认用它当编码前缀（编码 = 开头字母 + 三位序号，例如 U001）。
-- 风险已知：只加一个可空的列与一条 CHECK（先 NOT VALID 再 VALIDATE，旧行都是空，不改数据）；不碰空间台账里已有房间的编码。
-- 回滚：docs/rollback/788_room_category_code_prefix.down.sql。

ALTER TABLE room_categories ADD COLUMN code_prefix text;
ALTER TABLE room_categories ADD CONSTRAINT room_categories_code_prefix_ck CHECK (code_prefix IS NULL OR code_prefix ~ '^[A-Z]{1,4}$') NOT VALID;
ALTER TABLE room_categories VALIDATE CONSTRAINT room_categories_code_prefix_ck;
COMMENT ON COLUMN room_categories.code_prefix IS '房间编号开头字母（1–4 个大写字母）：后台「批量建房间」默认的编码前缀；空 = 按业态的默认（大厅类 BED，其余 R）';
