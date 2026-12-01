-- 8.3.4 学堂新题型（docs/V830_ACADEMY_HUMANITIES.md 第 4.3、9 节）：排序 order（时间线、先后）与配对 match（人物—观点、作品—作者）。
-- 题库里选项按正确顺序存（配对每项「左｜右」），答案恒为 [0…n−1]；出题时打乱，卷子快照存打乱后的样子（options、rights、answer）。
-- 风险已知：只把 academy_questions.kind 的约束换成多两个取值的，不改数据；新约束先 NOT VALID 再 VALIDATE（表只有几百行，同一个事务里校验）。
-- 回滚：docs/rollback/786_academy_qtypes.down.sql（题库里有这两种题时中止）。

ALTER TABLE academy_questions DROP CONSTRAINT academy_questions_kind_check;
ALTER TABLE academy_questions ADD CONSTRAINT academy_questions_kind_check
  CHECK (kind IN ('single', 'multi', 'judge', 'recall', 'order', 'match')) NOT VALID;
ALTER TABLE academy_questions VALIDATE CONSTRAINT academy_questions_kind_check;

COMMENT ON COLUMN academy_questions.kind IS 'single 单选 / multi 多选 / judge 判断 / recall 问答卡（自己评记没记住）/ order 排序（选项按正确顺序存）/ match 配对（每项「左｜右」）';
COMMENT ON COLUMN academy_attempts.questions IS '抽到的题的快照：[{id, kind, skill, stem, options, rights?, answer, explanation}]；排序、配对存打乱后的样子（answer 是打乱后的下标）';
