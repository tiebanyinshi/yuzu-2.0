-- 回滚 786_academy_qtypes.sql（8.3.4 学堂排序、配对题型）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 题库里还有排序、配对题时中止：先在「学堂 → 课程 → 题库」把这些题停用后删掉或改成别的题型（课件包导入的同时把课件包回到旧版）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM academy_questions WHERE kind IN ('order', 'match')) THEN
    RAISE EXCEPTION '题库里还有排序、配对题，先处理再回滚';
  END IF;
END $$;
ALTER TABLE academy_questions DROP CONSTRAINT academy_questions_kind_check;
ALTER TABLE academy_questions ADD CONSTRAINT academy_questions_kind_check CHECK (kind IN ('single', 'multi', 'judge', 'recall'));
COMMENT ON COLUMN academy_questions.kind IS 'single 单选 / multi 多选 / judge 判断 / recall 问答卡（自己评记没记住）';
COMMENT ON COLUMN academy_attempts.questions IS '抽到的题的快照：[{id, kind, skill, stem, options, answer, explanation}]';
DELETE FROM schema_migrations WHERE version = '786_academy_qtypes.sql';
COMMIT;
