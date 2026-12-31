-- 「项目与房间」补上升级时漏掉、填少了的房型（试营业前排查，2026-12-31；接迁移 1194，docs/MASSAGE_CATEGORY_UNIFICATION.md MC4）：
--   迁移 1194 把原来「不限」的房型列落定成明确的项目分类，有两处落得不对，升级以后这些房排不进项目（ROOM_NOT_FOR_ITEM）：
--   ① 漏掉：开单即占用的房型（source = 'party'：按小时收的足浴包房、轰趴房）只按 room_categories.business_types 认。
--      「房间价格表」建的房型这一列是空的，业态写在每间房（spaces.business_type）和房间类型组头（room_groups.business_type）上，整列没落定；
--   ② 填少：名称、业态里认出不止一种的（出厂的「按摩房」业态是 按摩、踩背、头疗），只照先认到的那一种填（头疗），康疗、康养、中医都没了。
--   这里照 1194 的同一张对照表：① 没有的列补上（多看组头和名下房间的业态）；② 与 1194 自动填的一模一样、又认出不止一种的，把几种合到一起
--   （与后台「按店主说的填好」同一个算法，src/shared/room-waits.ts suggestedItemCategories）。
--   别的列一律不动：门店自己改过的、存成空的（「都不做」）都照旧；首选不动。可以重复跑。
-- 只改一行设置（settings / store_settings 的 room_center_rules），不改表结构，不碰单据与账本。
-- 风险已知：只放宽能做的分类，不收紧；补多了在后台「房间 → 项目与房间」去掉勾就行。回滚见 docs/rollback/1199_massage_matrix_party_rooms.down.sql。

DO $$
DECLARE
  v_global jsonb;
  v_store_value jsonb;
  v_value jsonb;
  v_ids_map jsonb;
  v_names_map jsonb;
  v_store record;
  v_col record;
  v_ids bigint[];
  v_names text[];
  v_first text[];
  v_wanted text[];
  v_changed boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM item_room_groups WHERE venue_scope = 'room') THEN
    RETURN;
  END IF;

  SELECT value INTO v_global FROM settings WHERE key = 'room_center_rules' AND jsonb_typeof(value) = 'object';

  FOR v_store IN SELECT id FROM stores ORDER BY id LOOP
    v_store_value := (SELECT value FROM store_settings WHERE store_id = v_store.id AND key = 'room_center_rules' AND jsonb_typeof(value) = 'object');
    v_value := COALESCE(v_store_value, v_global, '{}'::jsonb);
    v_ids_map := CASE WHEN jsonb_typeof(v_value->'itemCategoryIds') = 'object' THEN v_value->'itemCategoryIds' ELSE '{}'::jsonb END;
    v_names_map := CASE WHEN jsonb_typeof(v_value->'itemCategories') = 'object' THEN v_value->'itemCategories' ELSE '{}'::jsonb END;
    v_changed := false;

    FOR v_col IN
      SELECT c.id::text AS key, c.source,
             concat_ws(' ', c.name, array_to_string(c.business_types, ' ')) AS own_words,
             concat_ws(' ', c.name, array_to_string(c.business_types, ' '), g.name, g.business_type,
               (SELECT string_agg(DISTINCT s.business_type, ' ') FROM spaces s WHERE s.room_category_id = c.id AND s.active)) AS words
      FROM room_categories c
      LEFT JOIN room_groups g ON g.id = c.group_id AND g.active AND g.deleted_at IS NULL
      WHERE c.store_id = v_store.id AND c.active AND c.deleted_at IS NULL AND c.source IN ('party', 'service')
      ORDER BY c.id
    LOOP
      IF v_col.source = 'party' THEN
        -- ① 棋牌房、娱乐室这类不做项目的不补（与 1194 认的字一样）；轰趴、派对房只做大堂的
        CONTINUE WHEN v_ids_map ? v_col.key OR v_col.words !~* '(足浴|轰趴|派对|按摩|SPA|头疗|踩背)';
        v_wanted := CASE WHEN v_col.words ~ '(轰趴|派对)' THEN ARRAY['大堂按摩'] END;
      ELSE
        -- ② 1194 只看房型自己的名称、业态，照 足浴 → SPA → 头疗 → 按摩 先认到的一种填
        CONTINUE WHEN NOT v_ids_map ? v_col.key;
        v_wanted := NULL;
        v_first := CASE
          WHEN v_col.own_words ~ '足浴' THEN ARRAY['大堂按摩', '包房足浴', '足部疗愈', '伊索足浴', '足疗采耳', '足疗', '采耳', '加项', '小项']
          WHEN v_col.own_words ~ 'SPA' THEN ARRAY['大堂按摩', 'SPA', 'SPA头疗', '面护', '加项', '小项']
          WHEN v_col.own_words ~ '头疗' THEN ARRAY['大堂按摩', '头疗房', '头疗', 'SPA头疗', '加项', '小项']
        END;
        CONTINUE WHEN v_first IS NULL;
        SELECT COALESCE(array_agg(id ORDER BY id), '{}'::bigint[]) INTO v_ids FROM item_room_groups WHERE venue_scope = 'room' AND name = ANY (v_first);
        -- 与 1194 填的不是一模一样：门店自己设的，不动
        CONTINUE WHEN jsonb_typeof(v_ids_map->v_col.key) IS DISTINCT FROM 'array' OR cardinality(v_ids) = 0;
        CONTINUE WHEN v_ids <> ARRAY(SELECT x::bigint FROM jsonb_array_elements_text(v_ids_map->v_col.key) x ORDER BY x::bigint);
      END IF;

      IF v_wanted IS NULL THEN
        v_wanted := ARRAY['大堂按摩', '加项', '小项']
          || CASE WHEN v_col.words ~ '足浴' THEN ARRAY['包房足浴', '足部疗愈', '伊索足浴', '足疗采耳', '足疗', '采耳'] ELSE '{}'::text[] END
          || CASE WHEN v_col.words ~* 'SPA' THEN ARRAY['SPA', 'SPA头疗', '面护'] ELSE '{}'::text[] END
          || CASE WHEN v_col.words ~ '头疗' THEN ARRAY['头疗房', '头疗', 'SPA头疗'] ELSE '{}'::text[] END
          || CASE WHEN v_col.words ~ '(按摩|踩背|理疗|中医)' THEN ARRAY['康疗', '康养', '中医', '头疗房', '头疗', 'SPA头疗'] ELSE '{}'::text[] END;
      END IF;
      SELECT array_agg(id ORDER BY sort_order, id), array_agg(name ORDER BY sort_order, id) INTO v_ids, v_names
      FROM item_room_groups WHERE venue_scope = 'room' AND name = ANY (v_wanted);
      -- 店里的分类改过名、一个都对不上：照 1194 对技师服务房型的做法给全部房厅分类（升级以前就是不限）
      IF v_ids IS NULL THEN
        SELECT array_agg(id ORDER BY sort_order, id), array_agg(name ORDER BY sort_order, id) INTO v_ids, v_names
        FROM item_room_groups WHERE venue_scope = 'room';
      END IF;
      CONTINUE WHEN v_ids_map ? v_col.key AND v_ids_map->v_col.key = to_jsonb(v_ids);

      v_ids_map := v_ids_map || jsonb_build_object(v_col.key, to_jsonb(v_ids));
      v_names_map := v_names_map || jsonb_build_object(v_col.key, to_jsonb(v_names));
      v_changed := true;
    END LOOP;

    CONTINUE WHEN NOT v_changed;
    v_value := v_value || jsonb_build_object('itemCategoryIds', v_ids_map, 'itemCategories', v_names_map);
    IF v_store_value IS NULL AND v_store.id = 1 THEN
      INSERT INTO settings (key, value, updated_at) VALUES ('room_center_rules', v_value, clock_timestamp())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
      v_global := v_value;
    ELSE
      INSERT INTO store_settings (store_id, key, value, updated_at) VALUES (v_store.id, 'room_center_rules', v_value, clock_timestamp())
      ON CONFLICT (store_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
    END IF;
  END LOOP;
END $$;
