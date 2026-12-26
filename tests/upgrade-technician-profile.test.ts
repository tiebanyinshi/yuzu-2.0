// 迁移 708、709（技师板块第 5 批，docs/TECH_1216.md 第 5.4、9 节；JF22）：名册加对客资料与第 2、3 张照片。
//   · 旧库（707 为止）里挂着单张照片的技师：升级后照片照旧是第 1 张（封面），第 2、3 张为空，版本号不变；
//   · 已有技师的对客展示一律是关（要本人同意后店长打开），简介、擅长标签为空；
//   · 新约束生效（简介超长、标签超过 6 个、第 2 张指向不存在的照片都被拒绝），709 校验通过。
// 全部是合成数据。

import { describe, expect, it } from 'vitest';
import { hashPassword } from '../src/server/auth/password';
import { migrate } from '../src/server/migrate';
import { photoUrlsOf } from '../src/shared/technician-ranking';
import { migrationsFrom, PASSWORD, schemaBefore, upgradeSql } from './helpers';

const sql = upgradeSql();

describe('迁移 708、709 · 名册的对客资料', () => {
  it('旧的单张照片升级后仍是第 1 张（封面）；对客展示默认关；新约束生效', async () => {
    await schemaBefore(sql, '708_technician_profile.sql');
    const hash = await hashPassword(PASSWORD);
    const [owner] = await sql<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, password_hash) VALUES ('owner', '店主', 'owner', ${hash}) RETURNING id`;
    const [photo] = await sql<{ id: number }[]>`
      INSERT INTO technician_photos (sha256, mime, data, size_bytes, created_by)
      VALUES (${'b'.repeat(64)}, 'image/png', ${Buffer.from([1, 2, 3])}, 3, ${owner!.id}) RETURNING id`;
    const [withPhoto] = await sql<{ id: number }[]>`
      INSERT INTO technicians (tech_no, name, gender, grade, created_by, photo_id, photo_version)
      VALUES ('U1', '有照片', 'female', 'professional', ${owner!.id}, ${photo!.id}, 1) RETURNING id`;
    const [noPhoto] = await sql<{ id: number }[]>`
      INSERT INTO technicians (tech_no, name, gender, grade, created_by) VALUES ('U2', '没照片', 'female', 'professional', ${owner!.id}) RETURNING id`;

    expect(await migrate(sql, () => {})).toEqual(migrationsFrom('708_technician_profile.sql'));

    const rows = await sql<
      { id: number; photoId: number | null; photo2Id: number | null; photo3Id: number | null; photoVersion: number; intro: string; skillTags: string[]; customerVisible: boolean }[]
    >`
      SELECT id, photo_id, photo2_id, photo3_id, photo_version, intro, skill_tags, customer_visible FROM technicians ORDER BY tech_no`;
    const [a, b] = rows;
    expect(Number(a!.id)).toBe(Number(withPhoto!.id));
    expect(photoUrlsOf([a!.photoId === null ? null : Number(a!.photoId), a!.photo2Id, a!.photo3Id])).toEqual([`/api/technician-photos/${photo!.id}`]);
    expect(a).toMatchObject({ photo2Id: null, photo3Id: null, photoVersion: 1, intro: '', skillTags: [], customerVisible: false });
    expect(Number(b!.id)).toBe(Number(noPhoto!.id));
    expect(photoUrlsOf([b!.photoId, b!.photo2Id, b!.photo3Id])).toEqual([]);
    expect(b).toMatchObject({ customerVisible: false, intro: '' });

    // 约束都已校验（709）
    const constraints = await sql<{ conname: string; convalidated: boolean }[]>`
      SELECT conname, convalidated FROM pg_constraint
      WHERE conrelid = 'technicians'::regclass AND conname IN ('technicians_photo2_id_fkey', 'technicians_photo3_id_fkey', 'technicians_intro_check', 'technicians_skill_tags_check')
      ORDER BY conname`;
    expect(constraints).toEqual([
      { conname: 'technicians_intro_check', convalidated: true },
      { conname: 'technicians_photo2_id_fkey', convalidated: true },
      { conname: 'technicians_photo3_id_fkey', convalidated: true },
      { conname: 'technicians_skill_tags_check', convalidated: true },
    ]);
    const refused = (p: Promise<unknown>) =>
      p.then(
        () => 'ok',
        () => 'refused',
      );
    expect(await refused(sql`UPDATE technicians SET intro = ${'字'.repeat(41)} WHERE id = ${noPhoto!.id}`)).toBe('refused');
    expect(await refused(sql`UPDATE technicians SET intro = ' 前后空格 ' WHERE id = ${noPhoto!.id}`)).toBe('refused');
    expect(await refused(sql`UPDATE technicians SET skill_tags = ${['a', 'b', 'c', 'd', 'e', 'f', 'g']}::text[] WHERE id = ${noPhoto!.id}`)).toBe('refused');
    expect(await refused(sql`UPDATE technicians SET photo2_id = 999999 WHERE id = ${noPhoto!.id}`)).toBe('refused');
    expect(
      await refused(sql`UPDATE technicians SET photo3_id = ${photo!.id}, intro = ${'字'.repeat(40)}, skill_tags = ${['肩颈', '足底']}::text[], customer_visible = true WHERE id = ${noPhoto!.id}`),
    ).toBe('ok');
  });
});
