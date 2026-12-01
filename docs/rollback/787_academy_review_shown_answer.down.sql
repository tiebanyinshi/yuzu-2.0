-- 回滚 787_academy_review_shown_answer.sql（8.3.5 每日一练原样重提的答案）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 删这一列只丢「原样重提时照第一次的答案返回」的依据，作答流水、卡片、掌握度都不动。
BEGIN;
ALTER TABLE academy_reviews DROP COLUMN IF EXISTS shown_answer;
DELETE FROM schema_migrations WHERE version = '787_academy_review_shown_answer.sql';
COMMIT;
