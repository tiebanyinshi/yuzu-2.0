// 迁移 929（菜品理顺第 2 批，店主 2026-12-13 LS10，docs/DISH_UNIFY.md 第 4 节）升级：电子菜单卡上的图文搬到菜上，平板改读菜。
//   · 一张卡一个规格的：卡名与菜名不一样的记成平板菜名；英文、单位、小字、介绍、口味标签、图片、详情大图都搬到这道菜上；
//   · 几道菜合成一张卡的：图文搬到第一个规格的菜上，卡名不写到那道菜上（平板照旧显示卡名），记进「合成的卡」清单；
//   · 卡上空着的英文、单位、图片不把菜上原有的清掉；删掉的卡不搬；两边原来都有、不一样的，列进「改了哪几道」清单；
//   · 再跑一次搬数据，菜上的值不变、清单不重写。
// 拦的是：升级以后平板上的菜名、英文、图片变了，或合成的卡把卡名写到了第一道菜上。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { migrationsFrom, schemaBefore, upgradeSql } from './helpers';

const FILE = '929_dish_media.sql';
const sql = upgradeSql();

describe('迁移 929 · 平板的图文搬到菜上', () => {
  it('单规格的卡整套搬过去、卡名记成平板菜名；合成的卡不写卡名；空的不清、删掉的卡不搬；重跑不变', async () => {
    await schemaBefore(sql, FILE);
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_owner', '店主', 'owner', 'x') RETURNING id`;
    const by = staff!.id;
    const [station] = await sql<{ id: number }[]>`INSERT INTO kitchen_stations (name) VALUES ('热菜') RETURNING id`;
    const image = async (n: number) => {
      const data = Buffer.from([n]);
      const [r] = await sql<{ id: number }[]>`
        INSERT INTO emenu_images (sha256, mime, data, size_bytes, created_by) VALUES (${String(n).padStart(64, '0')}, 'image/png', ${data}, 1, ${by}) RETURNING id`;
      return Number(r!.id);
    };
    const [imgCard, imgDetail, imgItem, imgKeep] = [await image(1), await image(2), await image(3), await image(4)];
    const dish = async (name: string, extra: { nameEn?: string; unit?: string; imageId?: number | null } = {}) => {
      const [r] = await sql<{ id: number }[]>`
        INSERT INTO service_items (name, category, price, active, station_id, dish_name_en, dish_unit, dish_image_id)
        VALUES (${name}, '餐饮', 4200, true, ${station!.id}, ${extra.nameEn ?? ''}, ${extra.unit ?? ''}, ${extra.imageId ?? null}) RETURNING id`;
      return Number(r!.id);
    };
    const card = async (name: string, items: number[], media: Record<string, unknown> = {}, deleted = false) => {
      const [r] = await sql<{ id: number }[]>`
        INSERT INTO emenu_dishes ${sql({
          name,
          name_en: '',
          tagline: '',
          description: '',
          attrs: [],
          unit: '份',
          image_id: null,
          detail_image_id: null,
          tagline_en: '',
          description_en: '',
          attrs_en: [],
          unit_en: '',
          created_by: by,
          updated_by: by,
          // 删掉的卡：删除时刻、经办人一起，并且停用（表上的约束）
          deleted_at: deleted ? new Date() : null,
          deleted_by: deleted ? by : null,
          active: !deleted,
          ...media,
        } as never)} RETURNING id`;
      for (const [i, itemId] of items.entries()) await sql`INSERT INTO emenu_dish_specs (dish_id, item_id, label, sort_no) VALUES (${r!.id}, ${itemId}, ${items.length > 1 ? `规格${i}` : ''}, ${i})`;
      return Number(r!.id);
    };

    // 单规格、卡名不一样、整套图文；菜上原有英文与图（不一样，列清单）
    const shrimp = await dish('椒盐虾', { nameEn: 'Salt Shrimp', unit: '份', imageId: imgItem });
    await card('招牌椒盐虾', [shrimp], {
      name_en: 'Signature Shrimp',
      unit: '例',
      tagline: '（煎档）',
      tagline_en: '(Wok)',
      description: '现点现做',
      description_en: 'Made to order',
      attrs: ['辣度：微辣'],
      attrs_en: ['Spice: mild'],
      unit_en: 'plate',
      image_id: imgCard,
      detail_image_id: imgDetail,
    });
    // 单规格、卡名一样、卡上英文与图都空着：菜上原有的不清掉，也不算「改了」
    const rice = await dish('扬州炒饭', { nameEn: 'Fried Rice', imageId: imgKeep });
    await card('扬州炒饭', [rice]);
    // 几道菜合成一张卡：图文搬到第一个规格，卡名不写
    const big = await dish('清蒸鲈鱼（大）');
    const small = await dish('清蒸鲈鱼（小）');
    await card('清蒸鲈鱼', [big, small], { name_en: 'Steamed Bass', image_id: imgCard });
    // 删掉的卡不搬
    const gone = await dish('凉拌木耳');
    await card('老醋木耳', [gone], { name_en: 'Fungus' }, true);

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    const read = () => sql<Record<string, unknown>[]>`
      SELECT id, name, dish_menu_name, dish_name_en, dish_unit, dish_image_id, dish_tagline, dish_tagline_en, dish_intro, dish_intro_en,
             dish_attrs, dish_attrs_en, dish_unit_en, dish_detail_image_id
      FROM service_items WHERE id IN ${sql([shrimp, rice, big, small, gone])} ORDER BY id`;
    const after = await read();
    const of = (id: number) => after.find((r) => Number(r.id) === id)!;
    expect(of(shrimp)).toMatchObject({
      dishMenuName: '招牌椒盐虾',
      dishNameEn: 'Signature Shrimp',
      dishUnit: '例',
      dishImageId: imgCard,
      dishTagline: '（煎档）',
      dishTaglineEn: '(Wok)',
      dishIntro: '现点现做',
      dishIntroEn: 'Made to order',
      dishAttrs: ['辣度：微辣'],
      dishAttrsEn: ['Spice: mild'],
      dishUnitEn: 'plate',
      dishDetailImageId: imgDetail,
    });
    // 卡上的单位（默认「份」）菜上没写的补上
    expect(of(rice)).toMatchObject({ dishMenuName: '', dishNameEn: 'Fried Rice', dishUnit: '份', dishImageId: imgKeep });
    // 合成的卡：第一个规格拿到英文与图，平板菜名不写（卡名照旧在卡上）；第二个规格不动
    expect(of(big)).toMatchObject({ dishMenuName: '', dishNameEn: 'Steamed Bass', dishImageId: imgCard });
    expect(of(small)).toMatchObject({ dishMenuName: '', dishNameEn: '', dishImageId: null });
    expect(of(gone)).toMatchObject({ dishMenuName: '', dishNameEn: '' });

    const [moved] = await sql<{ value: { moved: { itemId: number; fields: string[] }[]; combined: { emenuName: string; items: string[] }[] } }[]>`
      SELECT value FROM settings WHERE key = 'dish_media_moved'`;
    expect(moved!.value.moved).toEqual([{ itemId: shrimp, name: '椒盐虾', emenuName: '招牌椒盐虾', fields: ['平板菜名', '英文名', '单位', '图片'] }]);
    expect(moved!.value.combined).toEqual([{ emenuName: '清蒸鲈鱼', items: ['清蒸鲈鱼（大）', '清蒸鲈鱼（小）'] }]);

    // 再跑一次搬数据（手工补跑也安全）：菜上不变，清单不重写
    const file = readFileSync(new URL(`../src/server/migrations/${FILE}`, import.meta.url), 'utf8');
    await sql.unsafe(file.slice(file.indexOf('-- 搬数据'), file.indexOf('DO $$')));
    expect(await read()).toEqual(after);
    const [again] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'dish_media_moved'`;
    expect(again!.value).toEqual(moved!.value);
  });
});
