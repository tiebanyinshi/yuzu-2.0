-- 按摩及助浴项目分类统一收口（店主 2026-12-31 拍板 MC1–MC5，设计见 docs/MASSAGE_CATEGORY_UNIFICATION.md）。
-- 将三套并存分类收口为唯一主表 item_room_groups（按 ID 关联），排房唯一以各店「房间 → 项目与房间」矩阵为准，
-- 技师技能改为显式 all_items + 纯单品 skill_item_ids；绝不改动已结账单据、已入账流水与历史提成。
-- 约束校验与并发索引见 1195_massage_category_unification_validate.sql。
-- 回滚见 docs/rollback/1195_massage_category_unification_validate.down.sql、docs/rollback/1194_massage_category_unification.down.sql。

-- ───────────── 1. 增量扩列（只增不删，保留旧列作只读镜像/回滚兼容） ─────────────

ALTER TABLE item_room_groups
  ADD COLUMN IF NOT EXISTS venue_scope text NOT NULL DEFAULT 'room',
  ADD COLUMN IF NOT EXISTS guest_display_name text,
  ADD COLUMN IF NOT EXISTS gift_eligible boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS hotkey text,
  ADD COLUMN IF NOT EXISTS product_category_code text NOT NULL DEFAULT 'AM-99';

COMMENT ON TABLE item_room_groups IS '唯一按摩及助浴项目分类主表（店主 2026-12-31 统一收口，MC1–MC5，docs/MASSAGE_CATEGORY_UNIFICATION.md）：全公司一份，下游（房间矩阵、对客双 APK、各店按分钟提成、券适用分类、前台点单 Tab 与快捷键、按摩礼遇、商品库归类）一律按 id 关联，改名零断链';
COMMENT ON COLUMN item_room_groups.name IS '系统内统一显示的项目分类名称（1–20 个字，去首尾空格，不重名）；改名同事务同步刷新 service_items.category / catalog_category_name 只读镜像列';
COMMENT ON COLUMN item_room_groups.venue_scope IS '三档场所属性：room 房厅可排房（进项目与房间矩阵）、pool_bath 泡池助浴（仅浴区，泡池工作台与 technician.pool 权限放行，不进房间）、bath_care 浴区护理（仅浴区，不进房间也不进泡池台）';
COMMENT ON COLUMN item_room_groups.guest_display_name IS '选填对客展示名（1–20 个字，如系统叫「中医」对客显示「中式理疗」）；空则对客端直接显示 name';
COMMENT ON COLUMN item_room_groups.gift_eligible IS '是否计入按摩礼遇（满额减裸票）与过夜消费门槛，默认 true';
COMMENT ON COLUMN item_room_groups.hotkey IS '收银台与房态选项目的数字快捷键（1–9，非空唯一）';
COMMENT ON COLUMN item_room_groups.product_category_code IS '对应的商品库康美类目编码（如 AM-01–AM-10 / AM-99），用于新建项目自动归档，不影响已有 SKU 编码';

ALTER TABLE item_room_groups
  ADD CONSTRAINT item_room_groups_venue_scope_check CHECK (venue_scope IN ('room', 'pool_bath', 'bath_care')) NOT VALID,
  ADD CONSTRAINT item_room_groups_guest_display_name_check CHECK (guest_display_name IS NULL OR (guest_display_name = btrim(guest_display_name) AND char_length(guest_display_name) BETWEEN 1 AND 20)) NOT VALID,
  ADD CONSTRAINT item_room_groups_hotkey_check CHECK (hotkey IS NULL OR hotkey ~ '^[1-9]$') NOT VALID,
  ADD CONSTRAINT item_room_groups_product_category_code_check CHECK (product_category_code ~ '^AM-[0-9]{2}(-[0-9]{2})?$') NOT VALID;

ALTER TABLE technicians
  ADD COLUMN IF NOT EXISTS all_items boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN technicians.all_items IS '显式全能开关（MC1，店主 2026-12-31）：true 表示全店在用需技师项目都能做（仍走等级价格档校验）；false 表示仅 skill_item_ids 中的单品可做（空数组 = 0 项可做）';

ALTER TABLE price_catalog_entries
  ADD COLUMN IF NOT EXISTS room_group_id bigint;
COMMENT ON COLUMN price_catalog_entries.room_group_id IS '按摩及助浴条目归属的唯一项目分类（item_room_groups.id，MC3）；section 列保留作导出与历史兼容镜像';
ALTER TABLE price_catalog_entries
  ADD CONSTRAINT price_catalog_entries_room_group_id_fkey FOREIGN KEY (room_group_id) REFERENCES item_room_groups (id) ON DELETE SET NULL NOT VALID;

ALTER TABLE service_item_spec_history
  ADD COLUMN IF NOT EXISTS room_group_id bigint;
COMMENT ON COLUMN service_item_spec_history.room_group_id IS '变更前的唯一项目分类（item_room_groups.id，只追加历史快照，有意不挂外键以免删除已清空的空分类时触发 ON DELETE SET NULL 改写只追加历史记录）';

ALTER TABLE coupon_templates
  ADD COLUMN IF NOT EXISTS scope_category_ids bigint[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN coupon_templates.scope_category_ids IS '按项目分类限定（scope = categories）时对应的唯一项目分类 ID 列表（item_room_groups.id，MC3）；改名后老券与新券均按 ID 核销';

-- ───────────── 2. 存量数据无损清洗（严格顺序：先迁技师技能与历史快照，再刷镜像列） ─────────────

-- 风险已知：以下 DO 块仅做存量配置无损清洗，绝不改动任何已结账单据、已入账流水或历史提成版本（提成仅以只追加方式插入新版本）：
--   1) 在修改 service_items.category 之前，先按旧分类把 technicians.skills 展开并入 skill_item_ids（去重），并将两项皆空的存量技师置 all_items = true，确保零掉技能；
--   2) 补齐在用需技师项目的 room_group_id，将「足浴包房」改名为「包房足浴」并回填 venue_scope / guest_display_name / hotkey / product_category_code；
--   3) 在刷新 service_items.category 之前，先向 service_item_spec_history 追加旧 (category, duration_minutes, room_group_id) 快照，并基于迁移前映射为最新按分钟提成版本追加含 categoryIds 的新版本、为券模板补齐 scope_category_ids；
--   4) 最后刷新 service_items 只读镜像列、回填 price_catalog_entries.room_group_id，并将各店 room_center_rules（含原「不限」列显式落定且排除浴区）与 guest_massage_config 迁至 category_id。
DO $$
DECLARE
  v_old_foot_id bigint;
  v_new_foot_id bigint;
  v_current_groups int;
  v_rec record;
  v_map jsonb;
  v_cat_name text;
  v_board_key text;
  v_boards jsonb;
  v_rule_val jsonb;
  v_ic jsonb;
  v_ip jsonb;
  v_ic_ids jsonb;
  v_ip_ids jsonb;
  v_ic_names jsonb;
  v_ip_names jsonb;
  v_col record;
  v_col_key text;
  v_ids_arr bigint[];
  v_names_arr text[];
  v_pref_ids_arr bigint[];
  v_pref_names_arr text[];
  v_all_room_ids bigint[];
  v_all_room_names text[];
  v_match_text text;
  v_gm_val jsonb;
  v_room_gids bigint[];
  v_lounge_gids bigint[];
  v_room_gnames text[];
  v_lounge_gnames text[];
  v_coupon_ids bigint[];
  v_store_row jsonb;
  v_global_row jsonb;
  v_has_store_row boolean;
  v_has_global_row boolean;
BEGIN
  -- Step 2.1（必须在改 service_items.category 之前）：技师技能无损迁移
  UPDATE technicians
  SET all_items = true, updated_at = clock_timestamp()
  WHERE cardinality(skills) = 0 AND cardinality(skill_item_ids) = 0 AND NOT all_items;

  UPDATE technicians t
  SET skill_item_ids = expanded.ids, updated_at = clock_timestamp()
  FROM (
    SELECT t2.id,
      COALESCE(
        (
          SELECT array_agg(DISTINCT item_id ORDER BY item_id)
          FROM (
            SELECT unnest(t2.skill_item_ids) AS item_id
            UNION
            SELECT i.id AS item_id
            FROM service_items i
            WHERE i.active AND i.technician_required AND i.dish_deleted_at IS NULL
              AND COALESCE(NULLIF(btrim(i.category), ''), '其他') = ANY(t2.skills)
          ) u
        ),
        '{}'::bigint[]
      ) AS ids
    FROM technicians t2
    WHERE cardinality(t2.skills) > 0
  ) expanded
  WHERE t.id = expanded.id AND t.skill_item_ids IS DISTINCT FROM expanded.ids;

  -- Step 2.2：补齐在用需技师项目的 room_group_id，并将「足浴包房」统一改名为「包房足浴」
  UPDATE service_items i
  SET room_group_id = g.id, updated_at = clock_timestamp()
  FROM item_room_groups g
  WHERE i.room_group_id IS NULL AND i.active AND i.technician_required AND i.dish_deleted_at IS NULL
    AND (btrim(i.category) = g.name OR (i.catalog_category_name IS NOT NULL AND btrim(i.catalog_category_name) = g.name));

  SELECT count(*)::int INTO v_current_groups FROM item_room_groups;
  IF v_current_groups < 40 THEN
    INSERT INTO item_room_groups (name, sort_order)
    SELECT s.name, COALESCE((SELECT max(sort_order) FROM item_room_groups), 0) + (row_number() OVER (ORDER BY s.first, s.name))::int
    FROM (
      SELECT btrim(i.category) AS name, min(COALESCE(i.catalog_sort, i.sort_order)) AS first
      FROM service_items i
      WHERE i.room_group_id IS NULL AND i.active AND i.technician_required AND i.dish_deleted_at IS NULL
        AND btrim(i.category) <> '' AND char_length(btrim(i.category)) <= 20
        AND NOT EXISTS (SELECT 1 FROM item_room_groups g WHERE g.name = btrim(i.category))
      GROUP BY 1
      ORDER BY 2, 1
      LIMIT (40 - v_current_groups)
    ) s
    ON CONFLICT (name) DO NOTHING;

    UPDATE service_items i
    SET room_group_id = g.id, updated_at = clock_timestamp()
    FROM item_room_groups g
    WHERE i.room_group_id IS NULL AND i.active AND i.technician_required AND i.dish_deleted_at IS NULL
      AND btrim(i.category) = g.name;
  END IF;

  -- 「足浴包房」→「包房足浴」（避免与房型同名）
  SELECT id INTO v_old_foot_id FROM item_room_groups WHERE name = '足浴包房';
  SELECT id INTO v_new_foot_id FROM item_room_groups WHERE name = '包房足浴';
  IF v_old_foot_id IS NOT NULL AND v_new_foot_id IS NULL THEN
    UPDATE item_room_groups SET name = '包房足浴', updated_at = clock_timestamp() WHERE id = v_old_foot_id;
  ELSIF v_old_foot_id IS NOT NULL AND v_new_foot_id IS NOT NULL THEN
    UPDATE service_items SET room_group_id = v_new_foot_id, updated_at = clock_timestamp() WHERE room_group_id = v_old_foot_id;
    UPDATE price_catalog_entries SET room_group_id = v_new_foot_id, updated_at = clock_timestamp() WHERE room_group_id = v_old_foot_id;
    DELETE FROM item_room_groups WHERE id = v_old_foot_id;
  END IF;

  -- Step 2.3：回填 item_room_groups 新增属性（venue_scope / guest_display_name / product_category_code / hotkey）
  UPDATE item_room_groups
  SET
    venue_scope = CASE
      WHEN name IN ('助浴', '泡池助浴') THEN 'pool_bath'
      WHEN name IN ('护理', '浴区护理') THEN 'bath_care'
      ELSE 'room'
    END,
    guest_display_name = CASE
      WHEN name = '中医' AND guest_display_name IS NULL THEN '中式理疗'
      ELSE guest_display_name
    END,
    product_category_code = CASE
      WHEN name IN ('康疗', '康养', '康美') THEN 'AM-01'
      WHEN name IN ('SPA', 'SPA身体') THEN 'AM-02'
      WHEN name = '中医' THEN 'AM-03'
      WHEN name = '面护' THEN 'AM-04'
      WHEN name IN ('头疗房', '头疗', 'SPA头疗') THEN 'AM-05'
      WHEN name IN ('大堂按摩', '足疗', '采耳', '包房足浴', '足浴包房', '足部疗愈', '伊索足浴', '足疗采耳') THEN 'AM-06'
      WHEN name IN ('加项', '小项') THEN 'AM-07'
      WHEN name IN ('助浴', '泡池助浴') THEN 'AM-08'
      WHEN name IN ('护理', '浴区护理') THEN 'AM-09'
      WHEN name LIKE '%泡池%' OR name LIKE '%私汤%' THEN 'AM-10'
      ELSE 'AM-99'
    END,
    updated_at = clock_timestamp()
  WHERE id > 0;

  -- 从 settings.item_category_keys 迁入数字快捷键 1–9（冲突时不抢，按 sort_order, id 先到先得）
  WITH raw_keys AS (
    SELECT
      CASE WHEN k.key = '足浴包房' THEN '包房足浴' ELSE btrim(k.key) END AS cat_name,
      btrim(k.value) AS hk
    FROM settings s, jsonb_each_text(s.value) AS k(key, value)
    WHERE s.key = 'item_category_keys' AND jsonb_typeof(s.value) = 'object'
      AND btrim(k.value) ~ '^[1-9]$'
  ),
  matched AS (
    SELECT DISTINCT ON (g.id) g.id, g.sort_order, r.hk
    FROM item_room_groups g
    JOIN raw_keys r ON r.cat_name = g.name
    ORDER BY g.id, r.hk
  ),
  unique_hk AS (
    SELECT DISTINCT ON (m.hk) m.id, m.hk
    FROM matched m
    ORDER BY m.hk, m.sort_order, m.id
  )
  UPDATE item_room_groups g
  SET hotkey = u.hk, updated_at = clock_timestamp()
  FROM unique_hk u
  WHERE g.id = u.id AND g.hotkey IS NULL;

  -- Step 2.4（必须在更新 service_items.category 之前）：先记录旧规格快照，并基于迁移前映射迁移提成与券模板
  CREATE TEMP TABLE _mc_old_item_cats ON COMMIT DROP AS
  SELECT i.id AS item_id, btrim(i.category) AS old_cat, i.room_group_id
  FROM service_items i
  WHERE i.room_group_id IS NOT NULL AND btrim(i.category) <> '';

  INSERT INTO service_item_spec_history (item_id, category, duration_minutes, until_at, room_group_id)
  SELECT i.id, btrim(i.category), i.duration_minutes, clock_timestamp(), i.room_group_id
  FROM service_items i
  JOIN item_room_groups g ON g.id = i.room_group_id
  WHERE i.technician_required AND btrim(i.category) <> g.name;

  -- 提成规则：对每个门店（含全局 store_id IS NULL）最新生效版本，若有 perMinute 且尚未写 categoryIds，只追加新版本（绝不改旧版本！）
  FOR v_rec IN
    SELECT DISTINCT ON (COALESCE(store_id, -1)) id, store_id, rules
    FROM commission_rule_versions
    ORDER BY COALESCE(store_id, -1), effective_at DESC, id DESC
  LOOP
    IF v_rec.rules ? 'perMinute'
       AND jsonb_typeof(v_rec.rules->'perMinute') = 'object'
       AND NOT ((v_rec.rules->'perMinute') ? 'categoryIds') THEN
      v_map := '{}'::jsonb;
      v_boards := COALESCE(v_rec.rules->'perMinute'->'boards', '[]'::jsonb);
      FOR v_col IN SELECT id, name FROM item_room_groups ORDER BY sort_order, id LOOP
        v_board_key := NULL;
        -- ① 直接按现名（或改名前的「足浴包房」）查旧 categories
        IF (v_rec.rules->'perMinute'->'categories') ? v_col.name THEN
          v_board_key := v_rec.rules->'perMinute'->'categories'->>v_col.name;
        ELSIF v_col.name = '包房足浴' AND (v_rec.rules->'perMinute'->'categories') ? '足浴包房' THEN
          v_board_key := v_rec.rules->'perMinute'->'categories'->>'足浴包房';
        END IF;
        -- ② 否则查迁移前属于该分类的旧项目 category 命中的提成板块（例如 SPA / SPA头疗 下的旧「SPA身体」）
        IF v_board_key IS NULL THEN
          SELECT v_rec.rules->'perMinute'->'categories'->>m.old_cat
          INTO v_board_key
          FROM _mc_old_item_cats m
          WHERE m.room_group_id = v_col.id AND (v_rec.rules->'perMinute'->'categories') ? m.old_cat
          GROUP BY m.old_cat
          ORDER BY count(*) DESC, m.old_cat
          LIMIT 1;
        END IF;
        -- ③ 再兜底按标准板块归属（仅在目标 boardKey 存在于 boards 时生效）
        IF v_board_key IS NULL THEN
          v_cat_name := CASE
            WHEN v_col.name IN ('SPA', 'SPA头疗', 'SPA身体', '面护', '中医', '采耳') THEN 'spa'
            WHEN v_col.name IN ('助浴', '泡池助浴', '护理', '浴区护理') THEN 'bath'
            WHEN v_col.name IN ('康疗', '康养', '康美', '包房足浴', '足浴包房', '大堂按摩', '足疗', '头疗', '头疗房', '加项', '小项') THEN 'care'
            ELSE NULL
          END;
          IF v_cat_name IS NOT NULL AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_boards) b WHERE b->>'key' = v_cat_name
          ) THEN
            v_board_key := v_cat_name;
          END IF;
        END IF;
        IF v_board_key IS NOT NULL AND v_board_key <> '' THEN
          v_map := v_map || jsonb_build_object(v_col.id::text, v_board_key);
        END IF;
      END LOOP;
      IF v_map <> '{}'::jsonb THEN
        INSERT INTO commission_rule_versions (store_id, rules, effective_at, note, created_by)
        VALUES (
          v_rec.store_id,
          jsonb_set(v_rec.rules, '{perMinute,categoryIds}', v_map, true),
          clock_timestamp(),
          '升级迁移：按摩分类改按编号关联',
          NULL
        );
      END IF;
    END IF;
  END LOOP;

  -- 券模板：按分类限定的模板补齐 scope_category_ids（含旧分类名如 SPA身体 → SPA / SPA头疗、足浴包房 → 包房足浴）
  FOR v_rec IN
    SELECT id, scope_categories
    FROM coupon_templates
    WHERE scope = 'categories' AND cardinality(scope_category_ids) = 0 AND cardinality(scope_categories) > 0
  LOOP
    SELECT COALESCE(array_agg(DISTINCT gid ORDER BY gid), '{}'::bigint[])
    INTO v_coupon_ids
    FROM (
      SELECT g.id AS gid
      FROM item_room_groups g
      WHERE g.name = ANY(v_rec.scope_categories)
         OR (g.name = '包房足浴' AND '足浴包房' = ANY(v_rec.scope_categories))
      UNION
      SELECT m.room_group_id AS gid
      FROM _mc_old_item_cats m
      WHERE m.old_cat = ANY(v_rec.scope_categories)
    ) x;
    IF cardinality(v_coupon_ids) > 0 THEN
      UPDATE coupon_templates SET scope_category_ids = v_coupon_ids, updated_at = clock_timestamp() WHERE id = v_rec.id;
    END IF;
  END LOOP;

  -- Step 2.5：刷新 service_items 只读镜像列 + 回填 price_catalog_entries.room_group_id
  UPDATE service_items i
  SET
    category = g.name,
    catalog_category_name = CASE WHEN i.catalog_category_code LIKE 'massage.%' THEN g.name ELSE i.catalog_category_name END,
    catalog_sort = CASE WHEN i.catalog_category_code LIKE 'massage.%' THEN 3000 + g.sort_order ELSE i.catalog_sort END,
    updated_at = clock_timestamp()
  FROM item_room_groups g
  WHERE i.room_group_id = g.id
    AND (
      i.category IS DISTINCT FROM g.name
      OR (i.catalog_category_code LIKE 'massage.%' AND (i.catalog_category_name IS DISTINCT FROM g.name OR i.catalog_sort IS DISTINCT FROM 3000 + g.sort_order))
    );

  -- 回填价目表按摩条目的 room_group_id（先按对接链接/已落库项，再按板块名称匹配）
  UPDATE price_catalog_entries e
  SET room_group_id = i.room_group_id
  FROM price_catalog_sets s, price_catalog_links l, service_items i
  WHERE e.set_id = s.id AND e.sheet = 'massage' AND e.room_group_id IS NULL
    AND l.store_id = s.store_id AND l.item_id = i.id AND i.room_group_id IS NOT NULL
    AND l.entry_key = ('massage|' || btrim(e.section) || '|' || btrim(e.category) || '|' || lower(regexp_replace(e.name, '\s+', '', 'g')));

  UPDATE price_catalog_entries e
  SET room_group_id = g.id
  FROM item_room_groups g
  WHERE e.sheet = 'massage' AND e.room_group_id IS NULL
    AND (btrim(e.section) = g.name OR (btrim(e.section) = '足浴包房' AND g.name = '包房足浴'));

  -- 生效中/草稿的「足浴包房」板块镜像刷新为「包房足浴」（同步原对接键避免断链）
  UPDATE price_catalog_entries e
  SET section = '包房足浴', updated_at = clock_timestamp()
  FROM price_catalog_sets s
  WHERE e.set_id = s.id AND s.status IN ('active', 'draft') AND e.sheet = 'massage' AND btrim(e.section) = '足浴包房';

  UPDATE price_catalog_links l
  SET entry_key = regexp_replace(l.entry_key, '^massage\|足浴包房\|', 'massage|包房足浴|')
  WHERE l.entry_key LIKE 'massage|足浴包房|%'
    AND NOT EXISTS (
      SELECT 1 FROM price_catalog_links l2
      WHERE l2.store_id = l.store_id AND l2.entry_key = regexp_replace(l.entry_key, '^massage\|足浴包房\|', 'massage|包房足浴|')
    );

  INSERT INTO price_item_codes (store_id, entry_key, sheet, item_code, source, created_by)
  SELECT store_id, regexp_replace(entry_key, '^massage\|足浴包房\|', 'massage|包房足浴|'), sheet, item_code, 'rename', created_by
  FROM price_item_codes
  WHERE entry_key LIKE 'massage|足浴包房|%'
  ON CONFLICT (store_id, entry_key) DO NOTHING;

  -- Step 2.6：迁移各店 room_center_rules（settings + store_settings）至 itemCategoryIds / itemPreferredIds 并显式落定原「不限」房型列
  SELECT COALESCE(array_agg(id ORDER BY sort_order, id), '{}'::bigint[]),
         COALESCE(array_agg(name ORDER BY sort_order, id), '{}'::text[])
  INTO v_all_room_ids, v_all_room_names
  FROM item_room_groups
  WHERE venue_scope = 'room';

  -- 逐店处理 room_center_rules（覆盖未曾保存过独立配置行、沿用默认或继承全公司配置的分店与总店）
  SELECT value INTO v_global_row FROM settings WHERE key = 'room_center_rules' AND jsonb_typeof(value) = 'object';
  v_has_global_row := v_global_row IS NOT NULL;

  FOR v_rec IN SELECT id AS store_id FROM stores ORDER BY id LOOP
    SELECT value INTO v_store_row FROM store_settings WHERE store_id = v_rec.store_id AND key = 'room_center_rules' AND jsonb_typeof(value) = 'object';
    v_has_store_row := v_store_row IS NOT NULL;

    -- 未存过 room_center_rules 且尚无任何房厅项目分类的全新空库直接跳过，不写多余设置行
    IF NOT v_has_store_row AND NOT (v_rec.store_id = 1 AND v_has_global_row) AND cardinality(v_all_room_ids) = 0 THEN
      CONTINUE;
    END IF;

    v_rule_val := COALESCE(v_store_row, v_global_row, '{}'::jsonb);
    v_ic := COALESCE(v_rule_val->'itemCategories', '{}'::jsonb);
    v_ip := COALESCE(v_rule_val->'itemPreferred', '{}'::jsonb);
    IF jsonb_typeof(v_ic) <> 'object' THEN v_ic := '{}'::jsonb; END IF;
    IF jsonb_typeof(v_ip) <> 'object' THEN v_ip := '{}'::jsonb; END IF;

    v_ic_ids := '{}'::jsonb;
    v_ip_ids := '{}'::jsonb;
    v_ic_names := '{}'::jsonb;
    v_ip_names := '{}'::jsonb;

    -- ① 转换已有列（只留 venue_scope = 'room'，并映射 足浴包房→包房足浴；若分店继承自总店，保留属于本店的列键）
    FOR v_col_key IN SELECT key FROM jsonb_object_keys(v_ic) AS key LOOP
      IF jsonb_typeof(v_ic->v_col_key) = 'array' THEN
        SELECT COALESCE(array_agg(g.id ORDER BY g.sort_order, g.id), '{}'::bigint[]),
               COALESCE(array_agg(g.name ORDER BY g.sort_order, g.id), '{}'::text[])
        INTO v_ids_arr, v_names_arr
        FROM item_room_groups g
        WHERE g.venue_scope = 'room'
          AND (
            g.name IN (SELECT btrim(x) FROM jsonb_array_elements_text(v_ic->v_col_key) x)
            OR (g.name = '包房足浴' AND '足浴包房' IN (SELECT btrim(x) FROM jsonb_array_elements_text(v_ic->v_col_key) x))
          );
        v_ic_ids := v_ic_ids || jsonb_build_object(v_col_key, to_jsonb(v_ids_arr));
        v_ic_names := v_ic_names || jsonb_build_object(v_col_key, to_jsonb(v_names_arr));
      END IF;
    END LOOP;

    -- ② 对本店在用、应进矩阵但此前未显式配置的列（原「不限」/「照价目表」），显式落定合理 room 分类（绝不包含浴区）
    IF cardinality(v_all_room_ids) > 0 THEN
      FOR v_col IN
        SELECT c.id, c.name, c.source, c.business_types
        FROM room_categories c
        LEFT JOIN room_groups rg ON rg.id = c.group_id AND rg.active AND rg.deleted_at IS NULL
        WHERE c.store_id = v_rec.store_id AND c.active AND c.deleted_at IS NULL
          AND (
            c.source IN ('service', 'hall')
            OR COALESCE(rg.dispatch_technician, false)
            OR (
              c.source = 'party'
              AND EXISTS (
                SELECT 1 FROM unnest(c.business_types) bt
                WHERE bt ~ '(足浴|轰趴|派对|按摩|SPA|头疗|踩背)'
              )
            )
          )
      LOOP
        v_col_key := v_col.id::text;
        IF NOT (v_ic_ids ? v_col_key) THEN
          v_match_text := v_col.name || ' ' || array_to_string(v_col.business_types, ' ');
          IF v_col.source = 'hall' THEN
            SELECT COALESCE(array_agg(id ORDER BY sort_order, id), '{}'::bigint[]),
                   COALESCE(array_agg(name ORDER BY sort_order, id), '{}'::text[])
            INTO v_ids_arr, v_names_arr
            FROM item_room_groups
            WHERE venue_scope = 'room' AND name IN ('大堂按摩', '足疗', '采耳', '加项', '小项');
          ELSIF v_col.source = 'party' AND v_match_text ~ '(轰趴|派对)' THEN
            SELECT COALESCE(array_agg(id ORDER BY sort_order, id), '{}'::bigint[]),
                   COALESCE(array_agg(name ORDER BY sort_order, id), '{}'::text[])
            INTO v_ids_arr, v_names_arr
            FROM item_room_groups
            WHERE venue_scope = 'room' AND name IN ('大堂按摩');
          ELSIF v_match_text ~ '足浴' THEN
            SELECT COALESCE(array_agg(id ORDER BY sort_order, id), '{}'::bigint[]),
                   COALESCE(array_agg(name ORDER BY sort_order, id), '{}'::text[])
            INTO v_ids_arr, v_names_arr
            FROM item_room_groups
            WHERE venue_scope = 'room' AND name IN ('大堂按摩', '包房足浴', '足部疗愈', '伊索足浴', '足疗采耳', '足疗', '采耳', '加项', '小项');
          ELSIF v_match_text ~ 'SPA' THEN
            SELECT COALESCE(array_agg(id ORDER BY sort_order, id), '{}'::bigint[]),
                   COALESCE(array_agg(name ORDER BY sort_order, id), '{}'::text[])
            INTO v_ids_arr, v_names_arr
            FROM item_room_groups
            WHERE venue_scope = 'room' AND name IN ('大堂按摩', 'SPA', 'SPA头疗', '面护', '加项', '小项');
          ELSIF v_match_text ~ '头疗' THEN
            SELECT COALESCE(array_agg(id ORDER BY sort_order, id), '{}'::bigint[]),
                   COALESCE(array_agg(name ORDER BY sort_order, id), '{}'::text[])
            INTO v_ids_arr, v_names_arr
            FROM item_room_groups
            WHERE venue_scope = 'room' AND name IN ('大堂按摩', '头疗房', '头疗', 'SPA头疗', '加项', '小项');
          ELSIF v_match_text ~ '(按摩|踩背|理疗|中医)' THEN
            SELECT COALESCE(array_agg(id ORDER BY sort_order, id), '{}'::bigint[]),
                   COALESCE(array_agg(name ORDER BY sort_order, id), '{}'::text[])
            INTO v_ids_arr, v_names_arr
            FROM item_room_groups
            WHERE venue_scope = 'room' AND name IN ('大堂按摩', '康疗', '康养', '中医', '头疗房', '头疗', 'SPA头疗', '加项', '小项');
          ELSE
            v_ids_arr := v_all_room_ids;
            v_names_arr := v_all_room_names;
          END IF;
          -- service 房型若因自定义分类名未命中关键词，退回全部 room 分类（绝不包含浴区），免得升级后一格都排不进
          IF v_col.source = 'service' AND cardinality(v_ids_arr) = 0 THEN
            v_ids_arr := v_all_room_ids;
            v_names_arr := v_all_room_names;
          END IF;
          v_ic_ids := v_ic_ids || jsonb_build_object(v_col_key, to_jsonb(v_ids_arr));
          v_ic_names := v_ic_names || jsonb_build_object(v_col_key, to_jsonb(v_names_arr));
        END IF;
      END LOOP;
    END IF;

    -- ③ 转换 itemPreferred（必须是 itemCategoryIds 对应列的子集，仅限 venue_scope = 'room'）
    FOR v_col_key IN SELECT key FROM jsonb_object_keys(v_ip) AS key LOOP
      IF jsonb_typeof(v_ip->v_col_key) = 'array' AND (v_ic_ids ? v_col_key) THEN
        SELECT COALESCE(array_agg(g.id ORDER BY g.sort_order, g.id), '{}'::bigint[]),
               COALESCE(array_agg(g.name ORDER BY g.sort_order, g.id), '{}'::text[])
        INTO v_pref_ids_arr, v_pref_names_arr
        FROM item_room_groups g
        WHERE g.venue_scope = 'room'
          AND g.id IN (SELECT (x)::bigint FROM jsonb_array_elements_text(v_ic_ids->v_col_key) x)
          AND (
            g.name IN (SELECT btrim(x) FROM jsonb_array_elements_text(v_ip->v_col_key) x)
            OR (g.name = '包房足浴' AND '足浴包房' IN (SELECT btrim(x) FROM jsonb_array_elements_text(v_ip->v_col_key) x))
          );
        IF cardinality(v_pref_ids_arr) > 0 THEN
          v_ip_ids := v_ip_ids || jsonb_build_object(v_col_key, to_jsonb(v_pref_ids_arr));
          v_ip_names := v_ip_names || jsonb_build_object(v_col_key, to_jsonb(v_pref_names_arr));
        END IF;
      END IF;
    END LOOP;

    v_rule_val := v_rule_val
      || jsonb_build_object('itemCategoryIds', v_ic_ids, 'itemPreferredIds', v_ip_ids, 'itemCategories', v_ic_names, 'itemPreferred', v_ip_names);

    IF v_has_store_row THEN
      UPDATE store_settings SET value = v_rule_val, updated_at = clock_timestamp() WHERE store_id = v_rec.store_id AND key = 'room_center_rules';
    ELSIF v_rec.store_id = 1 THEN
      IF v_has_global_row OR v_ic_ids <> '{}'::jsonb THEN
        INSERT INTO settings (key, value, updated_at)
        VALUES ('room_center_rules', v_rule_val, clock_timestamp())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
      END IF;
    ELSIF v_ic_ids <> '{}'::jsonb THEN
      INSERT INTO store_settings (store_id, key, value, updated_at)
      VALUES (v_rec.store_id, 'room_center_rules', v_rule_val, clock_timestamp())
      ON CONFLICT (store_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
    END IF;
  END LOOP;

  -- Step 2.7：迁移对客按摩双 APK 配置 guest_massage_config（settings + store_settings）至 roomGroupIds / loungeGroupIds
  FOR v_rec IN
    SELECT 1::bigint AS store_id, 'settings'::text AS tbl, value FROM settings WHERE key = 'guest_massage_config' AND jsonb_typeof(value) = 'object'
    UNION ALL
    SELECT store_id, 'store_settings'::text AS tbl, value FROM store_settings WHERE key = 'guest_massage_config' AND jsonb_typeof(value) = 'object'
  LOOP
    v_gm_val := v_rec.value;
    v_room_gids := '{}'::bigint[];
    v_room_gnames := '{}'::text[];
    IF jsonb_typeof(v_gm_val->'roomGroups') = 'array' THEN
      SELECT COALESCE(array_agg(g.id ORDER BY g.sort_order, g.id), '{}'::bigint[]),
             COALESCE(array_agg(g.name ORDER BY g.sort_order, g.id), '{}'::text[])
      INTO v_room_gids, v_room_gnames
      FROM item_room_groups g
      WHERE g.venue_scope = 'room'
        AND (
          g.name IN (SELECT btrim(x) FROM jsonb_array_elements_text(v_gm_val->'roomGroups') x)
          OR (g.name = '包房足浴' AND '足浴包房' IN (SELECT btrim(x) FROM jsonb_array_elements_text(v_gm_val->'roomGroups') x))
        );
    END IF;
    v_lounge_gids := '{}'::bigint[];
    v_lounge_gnames := '{}'::text[];
    IF jsonb_typeof(v_gm_val->'loungeGroups') = 'array' THEN
      SELECT COALESCE(array_agg(g.id ORDER BY g.sort_order, g.id), '{}'::bigint[]),
             COALESCE(array_agg(g.name ORDER BY g.sort_order, g.id), '{}'::text[])
      INTO v_lounge_gids, v_lounge_gnames
      FROM item_room_groups g
      WHERE g.venue_scope = 'room'
        AND (
          g.name IN (SELECT btrim(x) FROM jsonb_array_elements_text(v_gm_val->'loungeGroups') x)
          OR (g.name = '包房足浴' AND '足浴包房' IN (SELECT btrim(x) FROM jsonb_array_elements_text(v_gm_val->'loungeGroups') x))
        );
    END IF;
    v_gm_val := v_gm_val
      || jsonb_build_object(
        'roomGroupIds', to_jsonb(v_room_gids),
        'loungeGroupIds', to_jsonb(v_lounge_gids),
        'roomGroups', to_jsonb(v_room_gnames),
        'loungeGroups', to_jsonb(v_lounge_gnames)
      );
    IF v_rec.tbl = 'settings' THEN
      UPDATE settings SET value = v_gm_val, updated_at = clock_timestamp() WHERE key = 'guest_massage_config';
    ELSE
      UPDATE store_settings SET value = v_gm_val, updated_at = clock_timestamp() WHERE store_id = v_rec.store_id AND key = 'guest_massage_config';
    END IF;
  END LOOP;
END $$;
