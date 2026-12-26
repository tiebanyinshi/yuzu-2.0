-- 回滚 1157_cs_reviews_v3.sql（差评公示三步流程与修改权升级，docs/CS_REVIEWS.md）。
-- 先执行 docs/rollback/1158_cs_reviews_v3_validate.down.sql；先停服务、先备份；仅在没有勾选抄送员工行与 edit 流水/发送记录时允许自动回滚。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cs_review_cc_staff) THEN
    RAISE EXCEPTION '已有登记/编辑展开勾选的抄送员工记录，拒绝自动回滚 1157_cs_reviews_v3.sql';
  END IF;
  IF EXISTS (SELECT 1 FROM cs_review_events WHERE kind = 'edit')
     OR EXISTS (SELECT 1 FROM cs_review_sends WHERE kind = 'edit') THEN
    RAISE EXCEPTION '已有差评修改流水或修改补送记录，拒绝自动回滚 1157_cs_reviews_v3.sql';
  END IF;
END $$;

DROP TRIGGER IF EXISTS cs_review_cc_staff_open_only ON cs_review_cc_staff;
DROP TABLE IF EXISTS cs_review_cc_staff;

DROP TRIGGER IF EXISTS cs_review_departments_open_only ON cs_review_departments;
CREATE TRIGGER cs_review_departments_append_only
  BEFORE UPDATE OR DELETE ON cs_review_departments
  FOR EACH ROW EXECUTE FUNCTION yuzu_cs_review_append_only();

DROP FUNCTION IF EXISTS yuzu_cs_review_child_open_only();

CREATE OR REPLACE FUNCTION yuzu_cs_review_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '差评不能删除' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.store_id, NEW.client_key, NEW.occurred_on, NEW.dept_key, NEW.dept_name, NEW.content, NEW.summary, NEW.synthetic, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.store_id, OLD.client_key, OLD.occurred_on, OLD.dept_key, OLD.dept_name, OLD.content, OLD.summary, OLD.synthetic, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION '差评登记以后内容不能改，只能更新评查' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION '已闭环的差评不能再改' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending' AND NEW.status = 'checking')
    OR (OLD.status = 'checking' AND NEW.status IN ('rectifying', 'closed'))
    OR (OLD.status = 'rectifying' AND NEW.status = 'closed')) THEN
    RAISE EXCEPTION '评查状态只能按顺序往下走' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

ALTER TABLE cs_review_events DROP CONSTRAINT IF EXISTS cs_review_events_kind_check;
ALTER TABLE cs_review_events ADD CONSTRAINT cs_review_events_kind_check
  CHECK (kind IN ('submit', 'review', 'forward', 'reply'));
ALTER TABLE cs_review_events DROP COLUMN IF EXISTS request_hash;

ALTER TABLE cs_review_sends DROP CONSTRAINT IF EXISTS cs_review_sends_kind_check;
ALTER TABLE cs_review_sends ADD CONSTRAINT cs_review_sends_kind_check
  CHECK (kind IN ('submit', 'forward', 'review'));

DELETE FROM schema_migrations WHERE version = '1157_cs_reviews_v3.sql';
COMMIT;
