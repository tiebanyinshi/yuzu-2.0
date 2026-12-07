// 空间台账新模版「房型台账」第一批（docs/SPACES.md 第 13 节）：模版下载、预览（新 / 旧房型、每间房的状态、逐行问题）、按新模版导出再预览不丢不重。
// 只读：预览与导出都不写库。文件内容是合成样例。

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RoomTypePreview } from '../src/shared/room-types';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { readSheet } from '../src/server/lib/sheet-read';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx?.close());

const download = async (url: string) => {
  const res = await ctx.app.inject({ method: 'GET', url, headers: { cookie: ctx.owner } });
  expect(res.statusCode).toBe(200);
  return res.rawPayload;
};
const preview = async (body: Record<string, unknown>, cookie = ctx.owner) => api<RoomTypePreview>(ctx.app, cookie, 'POST', '/api/admin/spaces/room-types/preview', { fileName: 'rt.xlsx', ...body });

describe('房型台账：模版与预览', () => {
  it('模版就是需求附件的八列与头疗房那一行；原样预览：校验通过、新房型、8 间新房间、楼层按房号推', async () => {
    const tpl = await download('/api/admin/spaces/room-types/template');
    const book = readXlsx(tpl);
    expect(book.sheets[0]!.name).toBe('房间价格');
    expect(readSheet({ xlsxBase64: tpl.toString('base64') }).header).toEqual(['房型', '总数', '收费参考', '费用备注', '区域', 'CRM模块', '房间备注', '其他备注']);
    const r = await preview({ xlsxBase64: tpl.toString('base64') });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.issues).toEqual([]);
    const row = r.body.rows[0]!;
    expect(row).toMatchObject({ name: '头疗房', total: 8, feeRef: '399/2H起开', feeNote: '超时199/H\n999封顶过夜', area: 'SPA', module: '房态中心', isNew: true });
    expect(row.rooms.map((x) => x.code)).toEqual(['S310', 'S311', 'S312', 'S313', 'S315', 'S316', 'S317', 'S318']);
    expect(row.rooms.every((x) => x.state === 'new' && x.floor === 'L3')).toBe(true);
    expect(r.body.summary).toMatchObject({ types: 1, newTypes: 1, rooms: 8, newRooms: 8 });
  });

  it('CSV 也认；已有房型标「旧」；逐行问题定位到行；没有权限的拒绝', async () => {
    const csv = ['房型,总数,收费参考,费用备注,区域,CRM模块,房间备注,其他备注', 'SPA 房,2间,,,SPA,,"S301—S302（2间）",', '足浴房,3间,,,足浴,,"单人间：F301—F302（2间）",'].join('\r\n');
    const r = await preview({ fileName: 'rt.csv', csv });
    expect(r.status).toBe(200);
    expect(r.body.rows.map((x) => [x.name, x.isNew])).toEqual([
      ['SPA 房', false],
      ['足浴房', false],
    ]);
    expect(r.body.issues).toEqual([{ row: 3, message: '总间数与房间明细不符：总数 3 间，房间备注里是 2 间' }]);
    const denied = await preview({ fileName: 'rt.csv', csv }, ctx.clerk);
    expect(denied.status).toBe(403);
  });

  it('已有的房间：同房型「已有」、别的房型「换房型」；导出成新模版再预览，房号不丢不重、都是「已有」', async () => {
    const floor = (await ctx.sql<{ id: number }[]>`SELECT id FROM floors WHERE code = 'L3'`)[0]!.id;
    await ctx.sql`
      INSERT INTO spaces (code, floor_id, business_type, capacity, display_name)
      VALUES ('S501', ${floor}, 'SPA', 1, 'S501'), ('S502', ${floor}, 'SPA', 2, 'S502'), ('S503', ${floor}, 'SPA', 2, 'S503'), ('F501', ${floor}, '足浴', 4, 'F501')`;
    const csv = ['房型,总数,区域,房间备注', 'SPA 房,2,SPA,S501、F501'].join('\r\n');
    const r = await preview({ fileName: 'rt.csv', csv });
    expect(r.body.rows[0]!.rooms.map((x) => [x.code, x.state, x.currentType])).toEqual([
      ['S501', 'same', 'SPA 房'],
      ['F501', 'moved', '足浴房'],
    ]);

    const exported = await download('/api/admin/spaces/room-types/export');
    const sheet = readSheet({ xlsxBase64: exported.toString('base64') });
    const spaRow = sheet.rows.find((x) => x.cells[0] === 'SPA 房')!.cells;
    expect(spaRow.slice(0, 2)).toEqual(['SPA 房', '3间']);
    expect(spaRow[6]).toBe('单人间：S501（1间）\n双人间：S502、S503（2间）');
    const again = await preview({ xlsxBase64: exported.toString('base64') });
    expect(again.body.issues).toEqual([]);
    const rooms = again.body.rows.flatMap((x) => x.rooms);
    expect(new Set(rooms.map((x) => x.code)).size).toBe(rooms.length);
    expect(rooms.every((x) => x.state === 'same')).toBe(true);
    expect(rooms.map((x) => x.code)).toEqual(expect.arrayContaining(['S501', 'S502', 'S503', 'F501']));
    expect(again.body.rows.every((x) => !x.isNew)).toBe(true);
  });
});
