-- 8.3.5 学堂每日一练原样重提（测试会话在 #119 报的 P2）：排序、配对题按「员工、题、题的版本」打乱，
-- 原样重提时原来按题目当前的版本重新打乱，管理员中间只改了解析（版本变了）就会返回和第一次题面对不上的答案。
-- 作答流水记下这次给页面看的正确答案（打乱后的下标），原样重提照它返回。
-- 风险已知：只加一个可空的列，不改旧数据（旧行为空，原样重提按页面带回的那一版算）；作答流水只追加，加列不影响保护触发器。
-- 回滚：docs/rollback/787_academy_review_shown_answer.down.sql。

ALTER TABLE academy_reviews ADD COLUMN shown_answer jsonb;
COMMENT ON COLUMN academy_reviews.shown_answer IS '每日一练：这次给页面看的正确答案（选项下标；排序、配对是打乱后的下标），原样重提照它返回；测验与 8.3.5 以前的为空';
