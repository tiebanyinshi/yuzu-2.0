-- CRM 房态流程优化 P02 需求 2（店主 2026-12-08《CRM房态流程优化需求开发文档1》，设计见 docs/CRM_ROOM_FLOW.md 第 5 节）：
--   技师下钟后，房间里的客人钟都做完了，过后台设的分钟数（默认 20）自动按退房收尾、房间转待清；过夜的不动。
--   每分钟的任务第一次看到这间房「钟都做完了」时，把最后一个下钟的时刻（auto_dirty_from）与到点的时刻（auto_dirty_at）记在房态行上：
--   之后改了分钟数只影响之后下钟的房间（需求原文「配置修改仅影响之后的房间」）；期间又上了钟、换了客人，最后下钟的时刻变了就重新记。
-- 只加两列、可空，不改现有数据，不加约束、索引（按房态行主键读写）；不加操作编号类型（自动退房由每分钟的任务做，经办人「系统」）。
-- 风险已知：只加列；旧版本的代码不读这两列，回滚前后行为一样。
-- 回滚：docs/rollback/980_room_auto_dirty.down.sql。

ALTER TABLE space_room_states ADD COLUMN auto_dirty_from timestamptz;
ALTER TABLE space_room_states ADD COLUMN auto_dirty_at timestamptz;

COMMENT ON COLUMN space_room_states.auto_dirty_from IS '下钟后自动转待清（CRM 房态 P02 需求 2）：按哪一次下钟起算的（房里客人最后一个下钟的时刻）；没在倒计时为空';
COMMENT ON COLUMN space_room_states.auto_dirty_at IS '下钟后自动转待清：到这个时刻自动按退房收尾、转待清（起算时刻 + 当时后台设的分钟数）；没在倒计时为空';
