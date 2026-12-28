-- 交班盲点实点现金列扩为 bigint（2026-12-28 PR #1081 Codex 自动审查 P1 修复）：
--   取消手牌押金 / 预付 10 万硬上限后，单笔大额现金押金（如 ¥50,000,000 = 5,000,000,000 分）可超过 int4 上限（2,147,483,647）；
--   shifts.expected_cash 与 shifts.counted_cash 原即为 bigint，而 shift_blind_counts.counted_cash（迁移 760）建成了 integer，
--   会导致开启交班盲点（默认开）时收银员无法提交实点与交班。将其无损扩为 bigint，与 shifts 保持一致。
-- 回滚：docs/rollback/1175_shift_blind_counts_bigint.down.sql（若尚无超过 int4 上限的实点行可退回 integer）。

-- 风险已知：shift_blind_counts 每个班次最多写 1 行、全店行数极少，integer → bigint 为完全无损扩宽，不改不丢任何已有数据；旧版本代码经 postgres.js 统一解析为 JS number，回滚窗口内兼容。
ALTER TABLE shift_blind_counts
  ALTER COLUMN counted_cash TYPE bigint;

COMMENT ON COLUMN shift_blind_counts.counted_cash IS '提交的实点现金（分，bigint，与 shifts.counted_cash 一致）';
