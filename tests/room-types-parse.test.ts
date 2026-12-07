// 空间台账新模版「房型台账」的解析（docs/SPACES.md 第 13 节）：房间备注展开、间数核对、总数核对、重复、导出再导入不丢不重。
import { describe, expect, it } from 'vitest';
import { capacityOfLabel, compressRooms, expandRoomList, formatRoomNote, parseRoomNote, parseRoomTotal, parseRoomTypeSheet, ROOM_TYPE_COLUMNS } from '../src/shared/room-types';

const header = [...ROOM_TYPE_COLUMNS];
const row = (row: number, cells: Partial<Record<(typeof ROOM_TYPE_COLUMNS)[number], string>>) => ({ row, cells: header.map((h) => cells[h] ?? '') });

describe('房型台账解析', () => {
  it('验收基线：头疗房那一行', () => {
    const r = parseRoomTypeSheet(header, [
      row(2, {
        房型: '头疗房',
        总数: '8间',
        收费参考: '399/2H起开',
        费用备注: '超时199/H\n999封顶过夜',
        区域: 'SPA',
        CRM模块: '房态中心',
        房间备注: '单人间：S310—S311（2间）\n双人间：S312—S318（6间）',
      }),
    ]);
    expect(r.issues).toEqual([]);
    const t = r.rows[0]!;
    expect(t).toMatchObject({ name: '头疗房', total: 8, feeRef: '399/2H起开', feeNote: '超时199/H\n999封顶过夜', area: 'SPA', module: '房态中心', otherNote: '' });
    expect(t.groups).toEqual([
      { label: '单人间', capacity: 1, rooms: ['S310', 'S311'], skipped: [] },
      // 文档原文 S312—S318 标 6 间：按不含尾号 4 算（SL3）
      { label: '双人间', capacity: 2, rooms: ['S312', 'S313', 'S315', 'S316', 'S317', 'S318'], skipped: ['S314'] },
    ]);
    expect(t.groups.reduce((s, g) => s + g.rooms.length, 0)).toBe(8);
  });

  it('各种分隔符、单间、半角冒号与括号、后一半只写数字', () => {
    expect(expandRoomList('S310-S312').rooms).toEqual(['S310', 'S311', 'S312']);
    expect(expandRoomList('S310~S311').rooms).toEqual(['S310', 'S311']);
    expect(expandRoomList('S310～312').rooms).toEqual(['S310', 'S311', 'S312']);
    expect(expandRoomList('S310、S315、S320——S321').rooms).toEqual(['S310', 'S315', 'S320', 'S321']);
    expect(expandRoomList('s310 — s311').rooms).toEqual(['S310', 'S311']);
    expect(expandRoomList('A08-A10').rooms).toEqual(['A08', 'A09', 'A10']);
    expect(expandRoomList('S320').rooms).toEqual(['S320']);
    expect(parseRoomNote('双人间:S312-S313(2间)').groups).toEqual([{ label: '双人间', capacity: 2, rooms: ['S312', 'S313'], skipped: [] }]);
    expect(parseRoomNote('S401').groups).toEqual([{ label: '', capacity: null, rooms: ['S401'], skipped: [] }]);
    // 明写的尾号 4 不跳；跳过以后仍对不上照样报错
    expect(parseRoomNote('S312—S313、S314（2间）').errors[0]).toContain('解析出 3 间但标注 2 间');
    expect(parseRoomNote('S310—S318（6间）').errors[0]).toContain('解析出 9 间但标注 6 间');
  });

  it('写不对的房号与区间给原因', () => {
    expect(expandRoomList('S318—S310').error).toContain('比前面的小');
    expect(expandRoomList('S310—T311').error).toContain('字母不一样');
    expect(expandRoomList('S1—S9999').error).toContain('超过');
    expect(expandRoomList('310').error).toContain('写法不对');
  });

  it('间数与标注、总数与明细不符', () => {
    const r = parseRoomTypeSheet(header, [
      row(2, { 房型: '甲', 总数: '8间', 区域: 'SPA', 房间备注: '单人间：S310—S311（2间）\n双人间：S312—S313（6间）' }),
      row(3, { 房型: '乙', 总数: '3间', 区域: 'SPA', 房间备注: '单人间：S320—S321（2间）' }),
    ]);
    expect(r.issues).toEqual([
      { row: 2, message: '房间备注第 2 行（双人间）解析出 2 间但标注 6 间' },
      { row: 3, message: '总间数与房间明细不符：总数 3 间，房间备注里是 2 间' },
    ]);
  });

  it('房型、区域没填，总数看不懂，房型与房号重复', () => {
    const r = parseRoomTypeSheet(header, [
      row(2, { 总数: '1', 房间备注: 'S310' }),
      row(3, { 房型: '甲', 总数: '八间', 区域: 'SPA', 房间备注: 'S311' }),
      row(4, { 房型: '乙', 总数: '2', 区域: 'SPA', 房间备注: 'S320、S320' }),
      row(5, { 房型: '甲', 总数: '1', 区域: 'SPA', 房间备注: 'S310' }),
    ]);
    const messages = r.issues.map((i) => `${i.row}:${i.message}`);
    expect(messages).toContain('2:房型没填');
    expect(messages).toContain('2:区域没填');
    expect(messages).toContain('3:总数「八间」看不懂，请写成「8间」或 8');
    expect(messages).toContain('4:房号 S320 在这一行写了两次');
    expect(messages).toContain('5:房型「甲」与第 3 行重复');
    expect(messages).toContain('5:房号 S310 与第 2 行（）重复');
  });

  it('缺列整份拒绝；表头的其他写法也认', () => {
    expect(parseRoomTypeSheet(['房型', '总数'], []).issues[0]!.message).toContain('表头缺少「区域」「房间备注」');
    const r = parseRoomTypeSheet(['房型', '间数', '费用标准', '费用标注', '区域', '板块', '房间备注'], [{ row: 2, cells: ['A', '1', '99', '', 'SPA', '', 'S1'] }]);
    expect(r.issues).toEqual([]);
    expect(r.rows[0]).toMatchObject({ total: 1, feeRef: '99', module: '房态中心' });
  });

  it('导出的写法再解析回同样的房号（不丢不重）', () => {
    const groups = [
      { label: '单人间', rooms: ['S310', 'S311'] },
      { label: '双人间', rooms: ['S312', 'S313', 'S314', 'S320', 'S401', 'A08', 'A09', 'A10'] },
      { label: '', rooms: ['VIP1'] },
    ];
    const text = formatRoomNote(groups);
    expect(text).toBe('单人间：S310、S311（2间）\n双人间：S312—S314、S320、S401、A08—A10（8间）\nVIP1（1间）');
    expect(parseRoomNote(text).groups.map((g) => ({ label: g.label, rooms: g.rooms }))).toEqual(groups);
    expect(compressRooms(['S1', 'S2', 'S3', 'S5'])).toBe('S1—S3、S5');
  });

  it('几人房与总数', () => {
    expect(capacityOfLabel('单人间')).toBe(1);
    expect(capacityOfLabel('双人间')).toBe(2);
    expect(capacityOfLabel('6人间')).toBe(6);
    expect(capacityOfLabel('大床房')).toBeNull();
    expect(parseRoomTotal('8间')).toBe(8);
    expect(parseRoomTotal('８')).toBe(8);
    expect(parseRoomTotal('八间')).toBeNull();
  });
});
