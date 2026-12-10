-- 回滚 883_cost_card_items.sql（成本卡按店主样稿重做）。先回滚 884；先停服务、先备份；只在回到本版以前的版本时执行。
-- 已经有原料、按原料建的卡、出单明细或转交记录时中止：这是本版写下的记录，先导出核对再决定。
-- 权限换回去：四个板块的建卡并回「成本卡：建卡」（costcard.create），外联部的「填单换价」去掉；
-- 餐饮部、出品部负责人的「成本卡：全部」只给 883 当时确实去掉了、之后也没人再动过的加回（看配置日志；升级前店主自己去掉了的不加回，验收 P1）；
-- 后台岗位权限与个人微调里的四个板块项换回 costcard.create（有一项就算有）。每个岗位记一条配置日志。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cost_items) OR EXISTS (SELECT 1 FROM cost_card_item_lines) OR EXISTS (SELECT 1 FROM cost_card_issue_cards) OR EXISTS (SELECT 1 FROM cost_card_sends) THEN
    RAISE EXCEPTION '已经有成本卡原料、按原料建的卡、出单明细或转交记录，先导出核对再回滚';
  END IF;
END $$;
ALTER TABLE op_fences DISABLE TRIGGER op_fences_append_only;
DELETE FROM op_fences WHERE op_type IN ('cost_item', 'cost_item_price', 'cost_item_delete', 'cost_card_send');
ALTER TABLE op_fences ENABLE TRIGGER op_fences_append_only;
ALTER TABLE idempotency_keys DISABLE TRIGGER idempotency_keys_append_only;
DELETE FROM idempotency_keys WHERE op_type IN ('cost_item', 'cost_item_price', 'cost_item_delete', 'cost_card_send');
ALTER TABLE idempotency_keys ENABLE TRIGGER idempotency_keys_append_only;
DO $$
DECLARE
  t text;
  expression text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'op_fences'] LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = t::regclass AND conname = t || '_op_type_check';
    IF expression IS NOT NULL THEN
      expression := replace(expression, ' OR (op_type = ANY (ARRAY[''cost_item''::text, ''cost_item_price''::text, ''cost_item_delete''::text, ''cost_card_send''::text]))', '');
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t, t || '_op_type_check');
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (%s)', t, t || '_op_type_check', expression);
    END IF;
  END LOOP;
END $$;

-- 一份增减：四个板块项并回 costcard.create（加里有一项就加；去掉里四项都在才算去掉），costcard.price 去掉
CREATE FUNCTION pg_temp.yuzu_costcard_unadjust(cfg jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE a jsonb; r jsonb; boards text[] := ARRAY['costcard.dining', 'costcard.ent', 'costcard.kangmei', 'costcard.daily']; p text; had_a boolean; had_r boolean;
BEGIN
  IF cfg IS NULL OR jsonb_typeof(cfg) <> 'object' THEN RETURN cfg; END IF;
  a := CASE WHEN jsonb_typeof(cfg -> 'add') = 'array' THEN cfg -> 'add' END;
  r := CASE WHEN jsonb_typeof(cfg -> 'remove') = 'array' THEN cfg -> 'remove' END;
  had_a := coalesce(a ?| boards, false);
  had_r := coalesce(r ?& boards, false);
  IF a IS NOT NULL THEN
    FOREACH p IN ARRAY boards || ARRAY['costcard.price'] LOOP a := a - p; END LOOP;
    IF had_a AND NOT a ? 'costcard.create' THEN a := a || '["costcard.create"]'::jsonb; END IF;
    cfg := jsonb_set(cfg, '{add}', a);
  END IF;
  IF r IS NOT NULL THEN
    FOREACH p IN ARRAY boards || ARRAY['costcard.price'] LOOP r := r - p; END LOOP;
    IF had_r AND NOT r ? 'costcard.create' THEN r := r || '["costcard.create"]'::jsonb; END IF;
    cfg := jsonb_set(cfg, '{remove}', r);
  END IF;
  RETURN cfg;
END $$;
UPDATE settings s SET value = (SELECT jsonb_object_agg(e.k, pg_temp.yuzu_costcard_unadjust(e.v)) FROM jsonb_each(s.value) AS e(k, v))
WHERE s.key IN ('role_permissions', 'position_permissions') AND jsonb_typeof(s.value) = 'object' AND s.value <> '{}'::jsonb AND s.value::text LIKE '%"costcard.%';
UPDATE staff SET permission_adjust = pg_temp.yuzu_costcard_unadjust(permission_adjust) WHERE permission_adjust::text LIKE '%"costcard.%';
DROP FUNCTION pg_temp.yuzu_costcard_unadjust(jsonb);

INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', position_key,
       jsonb_build_object('added', CASE WHEN bool_or(permission LIKE 'costcard.%' AND permission <> 'costcard.price' AND permission <> 'costcard.all') THEN '["costcard.create"]'::jsonb ELSE '[]'::jsonb END,
                          'removed', to_jsonb(array_agg(permission ORDER BY permission) FILTER (WHERE permission <> 'costcard.all')), 'note', '回滚迁移 883（成本卡按样稿重做）')
FROM position_suggestions WHERE permission IN ('costcard.dining', 'costcard.ent', 'costcard.kangmei', 'costcard.daily', 'costcard.price') GROUP BY position_key;
INSERT INTO position_suggestions (position_key, permission)
SELECT DISTINCT position_key, 'costcard.create' FROM position_suggestions WHERE permission IN ('costcard.dining', 'costcard.ent', 'costcard.kangmei', 'costcard.daily')
ON CONFLICT DO NOTHING;
-- 「成本卡：全部」：这个岗位最近一条动过它的配置日志是 883 记的「去掉」（883 只给当时有的去掉、才记进 removed），现在又没有的才加回
CREATE TEMP TABLE yuzu_costcard_all_back ON COMMIT DROP AS
SELECT pc.key AS position_key FROM position_catalog pc
WHERE pc.key IN ('dining.lead', 'kitchen.lead')
  AND NOT EXISTS (SELECT 1 FROM position_suggestions s WHERE s.position_key = pc.key AND s.permission = 'costcard.all')
  AND (SELECT l.staff_id IS NULL AND l.detail ->> 'note' LIKE '%（迁移 883）' AND coalesce(l.detail -> 'removed' ? 'costcard.all', false)
       FROM position_config_log l
       WHERE l.position_key = pc.key AND (coalesce(l.detail -> 'added' ? 'costcard.all', false) OR coalesce(l.detail -> 'removed' ? 'costcard.all', false))
       ORDER BY l.id DESC LIMIT 1) IS TRUE;
INSERT INTO position_config_log (staff_id, action, position_key, detail)
SELECT NULL, 'suggestions', position_key, '{"added": ["costcard.all"], "removed": [], "note": "回滚迁移 883：加回 883 去掉的「成本卡：全部」"}'::jsonb
FROM yuzu_costcard_all_back ORDER BY position_key;
INSERT INTO position_suggestions (position_key, permission)
SELECT position_key, 'costcard.all' FROM yuzu_costcard_all_back
ON CONFLICT DO NOTHING;
DELETE FROM position_suggestions WHERE permission IN ('costcard.dining', 'costcard.ent', 'costcard.kangmei', 'costcard.daily', 'costcard.price');

DROP TABLE cost_card_sends;
DROP TABLE cost_card_issue_cards;
DROP TABLE cost_card_item_lines;
DROP TABLE cost_item_prices;
DROP TABLE cost_items;
DROP FUNCTION yuzu_cost_item_guard();
DELETE FROM schema_migrations WHERE version = '883_cost_card_items.sql';
COMMIT;
