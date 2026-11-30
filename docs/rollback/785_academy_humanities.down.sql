-- 回滚 785_academy_humanities.sql（8.3.1 学堂「人文素养」分类）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 还有人文素养分类的课程时中止：先在「学堂 → 课程」把这些课改到别的分类或删掉（导入过课件包的，课程连同进度、学分都在，不自动删）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM academy_courses WHERE category = 'humanities') THEN
    RAISE EXCEPTION '还有人文素养分类的课程，先改分类再回滚';
  END IF;
END $$;
ALTER TABLE academy_courses DROP CONSTRAINT academy_courses_category_check;
ALTER TABLE academy_courses ADD CONSTRAINT academy_courses_category_check
  CHECK (category IN ('culture', 'must_know', 'industry', 'skill', 'system', 'safety', 'management'));
COMMENT ON COLUMN academy_courses.category IS 'culture 汤崎之道 / must_know 应知应会 / industry 行业通识 / skill 岗位技能 / system 系统小课堂 / safety 安全 / management 管理';
DELETE FROM schema_migrations WHERE version = '785_academy_humanities.sql';
COMMIT;
