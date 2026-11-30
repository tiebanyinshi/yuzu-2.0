-- 8.3.1 学堂人文课（店主 2026-12-01，docs/V830_ACADEMY_HUMANITIES.md，PENDING_DECISIONS RW6）：
-- 知识中心新增一栏「人文素养」（humanities），放世界哲学史、世界艺术史等通识课。
-- 风险已知：只把 academy_courses.category 的约束换成多一个取值的，不改数据；新约束先 NOT VALID 再 VALIDATE（表只有几十行，同一个事务里校验）。
-- 回滚：docs/rollback/785_academy_humanities.down.sql（有人文素养分类的课时中止）。

ALTER TABLE academy_courses DROP CONSTRAINT academy_courses_category_check;
ALTER TABLE academy_courses ADD CONSTRAINT academy_courses_category_check
  CHECK (category IN ('culture', 'must_know', 'industry', 'skill', 'system', 'safety', 'management', 'humanities')) NOT VALID;
ALTER TABLE academy_courses VALIDATE CONSTRAINT academy_courses_category_check;

COMMENT ON COLUMN academy_courses.category IS 'culture 汤崎之道 / must_know 应知应会 / industry 行业通识 / skill 岗位技能 / system 系统小课堂 / safety 安全 / management 管理 / humanities 人文素养';
