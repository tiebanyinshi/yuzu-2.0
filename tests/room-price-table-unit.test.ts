// 房间价格表 5b（店主 2026-12-16，房间价格表设计稿（#719）第 6 节，JG10、JG13、JG14、JG24）：店里《房间价格表》的读法、
// 中文房号建议编号、以表为准的差异与导出往返（@shared/room-price-table），不接库、不接页面。
// 数据照店里那张表的结构自己造（真实文件不入库）：第 1 行合并的标题、第 2 行表头、A 列空着、「房间类型」纵向合并。

import { describe, expect, it } from 'vitest';
import {
  applyRoomPriceTableFixes,
  diffRoomPriceTable,
  exportRoomPriceTable,
  isRoomPriceTableHeader,
  parseRoomPriceMode,
  parseRoomPriceTable,
  parseRoomPriceTableGrid,
  planCells,
  roomPriceTableRowCells,
  snapshotOfTable,
  suggestRoomCode,
  suggestedRoomCodes,
  summarizeRoomPriceTable,
  type RoomPriceTableParse,
  type RoomPriceTableRow,
  type RoomPriceTableSnapshot,
} from '../src/shared/room-price-table';

const HEADER = ['房间类型', '房间名称', '可入住人数', '房间数量', '起开价', '超时每小时/其他时段', '过夜/封顶', '备注', '房号'];
const MASSAGE = '按摩期间免费；按摩结束免费30分钟';
type Line = [string, string, string, string, string, string, string, string, string];

/** 店里那张表的样子：35 行要导的（26 行直接认得、8 行中文房号、1 行床位号待补充）+ 2 行餐饮包房 */
const SHOP: Line[] = [
  ['按摩房', '单人按摩房', '1', '2', MASSAGE, '68', '399', '0点后开始卖过夜', 'M301、M302'],
  ['', '双人按摩房', '2', '3', MASSAGE, '88', '499', '0点后开始卖过夜', 'M303、M307、M308'],
  ['', '三人按摩房', '3', '1', MASSAGE, '98', '599', '', 'M309'],
  ['', '四人按摩房', '4', '1', MASSAGE, '118', '699', '', 'M310'],
  ['泰式房', '泰式房', '1', '1', '按摩期间免费；按摩结束免费20分钟', '68', '399', '', 'T301'],
  ['', '泰式房', '2', '1', '按摩期间免费；按摩结束免费20分钟', '88', '499', '', 'T302'],
  ['中医理疗房', '中医理疗房', '1', '1', MASSAGE, '68', '399', '', 'Z301'],
  ['', '中医理疗房', '2', '1', MASSAGE, '88', '499', '', 'Z302'],
  ['', '中医理疗房', '3', '1', MASSAGE, '98', '599', '', 'Z303'],
  ['SPA房', 'SPA单人房', '1', '1', MASSAGE, '88', '499', '', 'S301'],
  ['', 'SPA双人房', '2', '1', MASSAGE, '108', '599', '', 'S302'],
  ['', 'SPA三人房', '3', '1', MASSAGE, '128', '699', '', 'S303'],
  ['头疗房', '单人头疗房', '1', '1', MASSAGE, '68', '399', '', 'H301'],
  ['', '双人头疗房', '2', '1', MASSAGE, '88', '499', '', 'H302'],
  ['足浴包房', '两人足浴包房', '2', '3', '188/2小时', '88', '799/12H', '', 'F301，F302，F303'],
  ['', '四人足浴包房', '4', '6', '288/2小时', '128', '999/12H', '', 'F310–F316'],
  ['', '六人足浴包房', '6', '1', '388/2小时', '168', '1299/12H', '', 'F320'],
  ['', '八人足浴包房', '8', '1', '488/2小时', '188', '1599/12H', '', 'F321'],
  ['棋牌房', '小棋牌房', '4', '2', '158/2小时', '68', '799/12H', '', 'Q301 Q302'],
  ['', '中棋牌房', '6', '1', '198/2小时', '88', '899/12H', '', 'Q303'],
  ['', '大棋牌房', '8', '1', '258/2小时', '108', '999/12H', '', 'Q305'],
  ['客房', '豪华大床房', '2', '2', '499/3小时', '99', '699', '次日12点退房；客房不参与会员价活动', 'K801、K802'],
  ['', '舒享大床房', '2', '1', '399/3小时', '99', '599', '次日12点退房', 'K803'],
  ['轰趴房', '轰趴房（40㎡）', '15', '1', '899/6小时', '1299/12小时', '', '', 'P501'],
  ['', '轰趴房（70㎡）', '30', '1', '999/6小时', '1599/12小时', '', '', 'P502'],
  ['娱乐区', 'PS5', '4', '2', '39/1小时', '19.9', '', '', 'PS501、PS502'],
  ['', '台球', '4', '4', '19/1小时', '19.9', '', '', '台球01、台球02、台球03、台球04、'],
  ['', '斯诺克', '4', '1', '19/1小时', '59.9', '', '', '斯诺克'],
  ['', '乒乓求', '4', '1', '19/1小时', '19.9', '', '', '乒乓求'],
  ['', '电竞房', '2', '1', '19/1小时/人', '19.9', '', '', '二人电竞房'],
  ['', '电竞房', '4', '2', '19/1小时/人', '19.9', '', '', '四人电竞房01、四人电竞房02、'],
  ['', '拼豆房', '10', '1', '19/1小时/人', '19.9', '', '', '拼豆房'],
  ['', '飞镖', '4', '1', '29/1小时', '19.9', '', '', '飞镖'],
  ['', '桌游房', '8', '1', '19/1小时/人', '9.9', '', '', '桌游房'],
  ['休息大厅', '休息大厅', '20', '1', '免费', '', '', '可以按摩', '待补充'],
  ['餐饮包房', '小包', '待确认', '1', '低消888元\n套餐1288元/桌', '', '', '', 'C301'],
  ['', '大包', '待确认', '1', '低消1888元\n套餐2588元/桌', '', '', '', 'C302'],
];

/** 照 Excel 读出来的样子：第 1 行标题在 B1（合并 B1:I1）、第 2 行表头，A 列空着；行号是文件行号 */
const gridOf = (lines: readonly (readonly string[])[], header: readonly string[] = HEADER) => [
  { row: 1, cells: ['', '房间价格表', '', '', '', '', '', '', '', ''] },
  { row: 2, cells: ['', ...header] },
  ...lines.map((cells, i) => ({ row: i + 3, cells: ['', ...cells] })),
];
const rowsOf = (p: RoomPriceTableParse): RoomPriceTableRow[] => p.groups.flatMap((g) => g.rows);
const rowNamed = (p: RoomPriceTableParse, name: string) => rowsOf(p).find((r) => r.name === name)!;
const issuesOf = (p: RoomPriceTableParse) => p.issues.map((i) => `${i.row} ${i.level} ${i.message}`);

describe('认表头', () => {
  it('前 10 行里找；别名、全角、空格星号照认；导出带的板块、怎么收也认', () => {
    expect(isRoomPriceTableHeader(HEADER)).toBe(true);
    expect(isRoomPriceTableHeader(['', '*房间类型', '房型名称', '人数', '房 号'])).toBe(true);
    expect(isRoomPriceTableHeader(['房型', '大类', '房间号'])).toBe(false);
    const p = parseRoomPriceTableGrid(gridOf([['足浴包房', '两人足浴包房', '2', '1', '188/2小时', '88', '799/12H', '', 'F301', '休闲娱乐', '按小时']], [...HEADER, '板块', '怎么收']));
    expect(p.headerRow).toBe(2);
    expect(p.ok).toBe(true);
    expect(p.groups[0]!.department).toBe('leisure');
    expect(rowsOf(p)[0]!.modeWritten).toBe(true);
  });
  it('找不到表头、缺列整份不写', () => {
    expect(issuesOf(parseRoomPriceTableGrid([{ row: 1, cells: ['房间价格表'] }]))).toEqual(['1 error 前 10 行里找不到表头（要有「房间类型」「房间名称」「房号」）']);
    expect(issuesOf(parseRoomPriceTable(['房间类型', '房间名称', '房号'], []))).toEqual(['1 error 表头缺少「可入住人数」「起开价」列']);
  });
});

describe('店里这张表', () => {
  const p = parseRoomPriceTableGrid(gridOf(SHOP));

  it('分布：35 行里 26 行直接认得、8 行中文房号给建议、1 行床位号待补充，餐饮包房跳过，没有要先改的', () => {
    expect(summarizeRoomPriceTable(p)).toEqual({ rows: 35, direct: 26, namedRooms: 8, incomplete: 1, skipped: 2, errors: 0, warnings: 3 });
    expect(p.ok).toBe(true);
    expect(p.groups.map((g) => g.name)).toEqual(['按摩房', '泰式房', '中医理疗房', 'SPA房', '头疗房', '足浴包房', '棋牌房', '客房', '轰趴房', '娱乐区', '休息大厅']);
    expect(p.skipped).toEqual([
      { row: 38, group: '餐饮包房', name: '小包', reason: '餐饮包房这次不导，在「餐饮」里配（FJ29）' },
      { row: 39, group: '餐饮包房', name: '大包', reason: '餐饮包房这次不导，在「餐饮」里配（FJ29）' },
    ]);
  });

  it('标黄：尾号 4 没算、斯诺克之后比起开贵很多（JG24）、床位号没填全', () => {
    expect(issuesOf(p)).toEqual([
      '18 warn 区间里的 F314 按不设尾号 4 没算',
      '30 warn 之后每小时 59.9 比起开 19/1小时 贵很多，请核对是不是写反了',
      '37 warn 房号「待补充」没填全：照导，填上前前台开不了',
    ]);
    expect(rowNamed(p, '四人足浴包房').rooms).toEqual(['F310', 'F311', 'F312', 'F313', 'F315', 'F316']);
    expect(rowNamed(p, '四人足浴包房').skippedRooms).toEqual(['F314']);
    expect(rowNamed(p, '休息大厅')).toMatchObject({ incomplete: true, rooms: [], plan: { mode: 'free' }, remark: '可以按摩' });
  });

  it('合并格往下填；同组重名按人数补成「X · 单人 / 双人 / 三人」', () => {
    expect(p.groups.find((g) => g.name === '中医理疗房')!.rows.map((r) => [r.name, r.rawName, r.capacity])).toEqual([
      ['中医理疗房 · 单人', '中医理疗房', 1],
      ['中医理疗房 · 双人', '中医理疗房', 2],
      ['中医理疗房 · 三人', '中医理疗房', 3],
    ]);
    expect(p.groups.find((g) => g.name === '泰式房')!.rows.map((r) => r.name)).toEqual(['泰式房 · 单人', '泰式房 · 双人']);
    expect(p.groups.find((g) => g.name === '娱乐区')!.rows.map((r) => r.name)).toEqual(['PS5', '台球', '斯诺克', '乒乓求', '电竞房 · 双人', '电竞房 · 四人', '拼豆房', '飞镖', '桌游房']);
  });

  it('房号：顿号、全角逗号、空格分隔；末尾多余顿号不管', () => {
    expect(rowNamed(p, '双人按摩房').rooms).toEqual(['M303', 'M307', 'M308']);
    expect(rowNamed(p, '两人足浴包房').rooms).toEqual(['F301', 'F302', 'F303']);
    expect(rowNamed(p, '小棋牌房').rooms).toEqual(['Q301', 'Q302']);
    expect(rowNamed(p, '台球').namedRooms.map((n) => n.name)).toEqual(['台球01', '台球02', '台球03', '台球04']);
  });

  it('六种收法照第 6.1 节自动认，金额是整数分', () => {
    expect(rowNamed(p, '双人按摩房').plan).toEqual({
      mode: 'massage',
      freeMinutes: 30,
      hourPrice: 8800,
      startPrice: null,
      startHours: null,
      capPrice: null,
      capHours: null,
      overnightPrice: 49900,
      tiers: [],
      graceMinutes: 10,
    });
    expect(rowNamed(p, '双人按摩房').flags).toEqual({ overnightAfterMidnight: true, checkoutNoon: false, noMemberDiscount: false });
    expect(rowNamed(p, '泰式房 · 单人').plan!.freeMinutes).toBe(20);
    expect(rowNamed(p, '两人足浴包房').plan).toMatchObject({
      mode: 'hourly',
      startPrice: 18800,
      startHours: 2,
      hourPrice: 8800,
      capPrice: 79900,
      capHours: 12,
      overnightPrice: null,
      graceMinutes: 10,
    });
    expect(rowNamed(p, '豪华大床房').plan).toMatchObject({ mode: 'hotel', startPrice: 49900, startHours: 3, hourPrice: 9900, overnightPrice: 69900, graceMinutes: 15 });
    expect(rowNamed(p, '豪华大床房').flags).toEqual({ overnightAfterMidnight: false, checkoutNoon: true, noMemberDiscount: true });
    expect(rowNamed(p, '轰趴房（40㎡）').plan).toMatchObject({
      mode: 'package',
      tiers: [
        { hours: 6, price: 89900 },
        { hours: 12, price: 129900 },
      ],
      hourPrice: null,
      graceMinutes: null,
    });
    expect(rowNamed(p, 'PS5').plan).toMatchObject({ mode: 'hourly', startPrice: 3900, startHours: 1, hourPrice: 1990 });
    expect(rowNamed(p, '电竞房 · 四人').plan).toMatchObject({ mode: 'person', startPrice: 1900, startHours: 1, hourPrice: 1990 });
    expect(rowNamed(p, '拼豆房').capacity).toBe(10);
    expect(rowNamed(p, '休息大厅').plan).toMatchObject({ mode: 'free', hourPrice: null, startPrice: null, tiers: [] });
  });

  it('中文房号建议编号（JG14）：只放在 namedRooms.suggested，不混进 rooms', () => {
    const named = rowsOf(p).flatMap((r) => r.namedRooms.map((n) => [n.name, n.suggested]));
    expect(named).toEqual([
      ['台球01', 'TQ01'],
      ['台球02', 'TQ02'],
      ['台球03', 'TQ03'],
      ['台球04', 'TQ04'],
      ['斯诺克', 'SNK01'],
      ['乒乓求', 'PP01'],
      ['二人电竞房', 'DJ201'],
      ['四人电竞房01', 'DJ401'],
      ['四人电竞房02', 'DJ402'],
      ['拼豆房', 'PD01'],
      ['飞镖', 'FB01'],
      ['桌游房', 'ZY01'],
    ]);
    expect(rowNamed(p, '台球').rooms).toEqual([]);
    expect(Object.keys(suggestedRoomCodes(p))).toHaveLength(12);
  });
});

describe('中文房号建议编号', () => {
  it('人数从名字或这一行的人数来；表里已经有的编号往后排；认不出的为 null', () => {
    expect(suggestRoomCode('电竞房', 5, new Set())).toBe('DJ501');
    expect(suggestRoomCode('台球01', null, new Set(['TQ01']))).toBe('TQ02');
    expect(suggestRoomCode('斯诺克', null, new Set(['SNK01']))).toBe('SNK02');
    expect(suggestRoomCode('露台', 4, new Set())).toBeNull();
  });
  it('认不出的报「请写编号」；写成「中文（编号）」的照用、中文留作显示名', () => {
    const p = parseRoomPriceTableGrid(
      gridOf([
        ['娱乐区', '露台', '4', '1', '19/1小时', '19.9', '', '', '露台'],
        ['', '台球', '4', '2', '19/1小时', '19.9', '', '', '台球01（TQ11）、台球02(tq12)'],
      ]),
    );
    expect(issuesOf(p)).toEqual(['3 error 房号「露台」请写编号（字母开头，如 TQ01），中文可以写成「露台（编号）」留作显示名']);
    expect(rowNamed(p, '台球')).toMatchObject({ rooms: ['TQ11', 'TQ12'], roomNames: { TQ11: '台球01', TQ12: '台球02' }, namedRooms: [] });
  });
});

describe('问题清单', () => {
  const issues = (lines: Line[]) => issuesOf(parseRoomPriceTableGrid(gridOf(lines)));
  it('人数不是整数、起开价认不出、超时格认不出：整份不写', () => {
    expect(
      issues([
        ['足浴包房', 'A', '待确认', '1', '188/2小时', '88', '', '', 'F301'],
        ['', 'B', '2.5', '1', '188/2小时', '88', '', '', 'F302'],
        ['', 'C', '2', '1', '看着办', '88', '', '', 'F303'],
        ['', 'D', '2', '1', '188/2小时', '八十八', '', '', 'F305'],
        ['', 'E', '2', '1', '188/2小时', '88', '十二小时封顶', '', 'F306'],
      ]),
    ).toEqual([
      '3 error 可入住人数「待确认」要写整数，如 2',
      '4 error 可入住人数「2.5」要写整数，如 2',
      '5 error 起开价「看着办」认不出（写「188/2小时」「按摩期间免费；按摩结束免费30分钟」「19/1小时/人」或「免费」）',
      '6 error 超时每小时「八十八」认不出：写金额，如 68、19.9',
      '7 error 过夜 / 封顶「十二小时封顶」认不出：写「799/12H」（每 12 小时封顶）或金额（过夜价）',
    ]);
  });
  it('房号跨行重复是错；房间数量对不上标黄', () => {
    expect(
      issues([
        ['按摩房', '单人按摩房', '1', '3', MASSAGE, '68', '399', '', 'M301、M302'],
        ['', '双人按摩房', '2', '1', MASSAGE, '88', '499', '', 'M302'],
      ]),
    ).toEqual(['3 warn 房间数量写 3 间，房号数出 2 间', '4 error 房号 M302 与第 3 行（按摩房 / 单人按摩房）重复']);
  });
  it('同组重名、人数也一样：报重复；不同组同名不算', () => {
    expect(
      issues([
        ['按摩房', '按摩房', '2', '1', MASSAGE, '68', '399', '', 'M301'],
        ['', '按摩房', '2', '1', MASSAGE, '68', '399', '', 'M302'],
        ['泰式房', '按摩房', '2', '1', MASSAGE, '68', '399', '', 'T301'],
      ]),
    ).toEqual(['4 error 「按摩房」里房间名称「按摩房」与第 3 行重复（同名的要人数不一样，才能自动补成「按摩房 · 单人」这样）']);
  });
  it('「怎么收」写了照写的；写的与格子对不上是错', () => {
    const header = [...HEADER, '怎么收'];
    const p = parseRoomPriceTableGrid(
      gridOf(
        [
          ['棋牌房', '小棋牌房', '4', '1', '158/2小时', '68', '699', '', 'Q301', '客房'],
          ['', '中棋牌房', '4', '1', '158/2小时', '68', '', '', 'Q302', '按人按小时'],
          ['', '大棋牌房', '4', '1', '158/2小时', '68', '', '', 'Q303', '包月'],
        ],
        header,
      ),
    );
    expect(rowNamed(p, '小棋牌房').plan).toMatchObject({ mode: 'hotel', overnightPrice: 69900 });
    expect(issuesOf(p)).toEqual(['4 error 按人按小时的起开价写成「19/1小时/人」', '5 error 怎么收「包月」看不懂：写按摩后计时、按小时、只卖套餐、客房、按人按小时、不收之一，空着自动认']);
    expect(['按小时', '只卖套餐', '', '包月'].map(parseRoomPriceMode)).toEqual(['hourly', 'package', null, undefined]);
  });
  it('第一行房间类型没填、房号没填', () => {
    expect(issues([['', '单人按摩房', '1', '1', MASSAGE, '68', '399', '', 'M301']])).toEqual(['3 error 房间类型没填（第一行要写，合并格往下的可以空着）']);
    expect(issues([['按摩房', '单人按摩房', '1', '', MASSAGE, '68', '399', '', '']])).toEqual(['3 error 房号没填（还没定的写「待补充」）']);
  });
});

describe('以表为准的差异', () => {
  const p = parseRoomPriceTableGrid(gridOf(SHOP));
  const codes = suggestedRoomCodes(p);
  const same: RoomPriceTableSnapshot = { groups: snapshotOfTable(p, codes), inUse: [] };

  it('系统已经跟表一样：什么都不改', () => {
    const d = diffRoomPriceTable(same, p, codes);
    expect(d).toMatchObject({ newGroups: [], newRows: [], changedCells: [], newRooms: [], movedRooms: [], disabledRooms: [], disabledRows: [], disabledGroups: [], blocked: [], ok: true });
  });

  it('空系统：全部新建；中文房号没确认编号的拦下', () => {
    const d = diffRoomPriceTable({ groups: [], inUse: [] }, p, codes);
    expect(d.newGroups).toHaveLength(11);
    expect(d.newRows).toHaveLength(35);
    expect(d.newRooms).toHaveLength(51);
    expect(d.newRooms.find((r) => r.code === 'SNK01')).toEqual({ code: 'SNK01', group: '娱乐区', name: '斯诺克', displayName: '斯诺克' });
    expect(d.ok).toBe(true);
    const unconfirmed = diffRoomPriceTable({ groups: [], inUse: [] }, p, { ...codes, 斯诺克: '' });
    expect(unconfirmed.blocked).toEqual([{ code: '斯诺克', row: 30, reason: '房号「斯诺克」还没确认编号' }]);
    expect(unconfirmed.ok).toBe(false);
  });

  it('改了的格子旧 → 新、换行、停用；有人在用的停用或换行整份拦下', () => {
    const groups = structuredClone(same.groups);
    const foot = groups.find((g) => g.name === '足浴包房')!;
    foot.rows[0]!.plan = { ...foot.rows[0]!.plan, startPrice: 16800, capPrice: 69900 };
    // M308 原来在单人按摩房（表里在双人）、M399 表里没有、整行「七人足浴包房」与整组「虫洞」表里没有
    const massage = groups.find((g) => g.name === '按摩房')!;
    massage.rows[1]!.rooms = massage.rows[1]!.rooms.filter((r) => r.code !== 'M308');
    massage.rows[0]!.rooms.push({ code: 'M308' }, { code: 'M399' });
    foot.rows.push({ name: '七人足浴包房', capacity: 7, rooms: [{ code: 'F330' }], plan: foot.rows[0]!.plan, remark: '' });
    groups.push({ name: '虫洞', department: 'kangmei', rows: [{ name: '虫洞', capacity: 1, rooms: [{ code: 'W001' }], plan: { ...foot.rows[0]!.plan, mode: 'free' }, remark: '' }] });
    const d = diffRoomPriceTable({ groups, inUse: ['M308', 'F330'] }, p, codes);
    expect(d.changedCells).toEqual([
      { group: '足浴包房', name: '两人足浴包房', row: 17, field: '起开价', before: '168/2小时', after: '188/2小时' },
      { group: '足浴包房', name: '两人足浴包房', row: 17, field: '过夜/封顶', before: '699/12H', after: '799/12H' },
    ]);
    expect(d.movedRooms).toEqual([{ code: 'M308', group: '按摩房', name: '双人按摩房', from: { group: '按摩房', name: '单人按摩房' } }]);
    expect(d.disabledRooms.map((r) => r.code)).toEqual(['M399', 'F330', 'W001']);
    expect(d.disabledRows).toEqual([
      { group: '足浴包房', name: '七人足浴包房' },
      { group: '虫洞', name: '虫洞' },
    ]);
    expect(d.disabledGroups).toEqual(['虫洞']);
    expect(d.blocked).toEqual([
      { code: 'M308', row: 4, reason: 'M308 有人在用，不能从「按摩房 / 单人按摩房」换到「按摩房 / 双人按摩房」' },
      { code: 'F330', row: 0, reason: 'F330（足浴包房 / 七人足浴包房）有人在用，不能停用' },
    ]);
    expect(d.ok).toBe(false);
    // 没人在用就能写
    expect(diffRoomPriceTable({ groups, inUse: [] }, p, codes).ok).toBe(true);
  });

  it('解析有 error 的整份不写', () => {
    const bad = parseRoomPriceTableGrid(gridOf([['按摩房', '单人按摩房', '待确认', '1', MASSAGE, '68', '399', '', 'M301']]));
    expect(diffRoomPriceTable({ groups: [], inUse: [] }, bad).ok).toBe(false);
  });
});

describe('导出再导回', () => {
  const p = parseRoomPriceTableGrid(gridOf(SHOP));
  const codes = suggestedRoomCodes(p);
  const groups = snapshotOfTable(p, codes);

  it('带「板块」「怎么收」两列；中文房号写成「台球01（TQ01）」；房间类型只写组的第一行', () => {
    const x = exportRoomPriceTable({ groups });
    expect(x.header).toEqual([...HEADER, '板块', '怎么收', 'SKU编码']);
    expect(x.rows).toHaveLength(35);
    expect(x.groupSpans[0]).toEqual({ from: 0, to: 3 });
    const foot = x.rows.find((r) => r[1] === '四人足浴包房')!;
    expect(foot).toEqual(['', '四人足浴包房', '4', '6', '288/2小时', '128', '999/12H', '', 'F310—F313、F315、F316', '', '按小时', '']);
    expect(x.rows.find((r) => r[1] === '台球')![8]).toBe('台球01（TQ01）、台球02（TQ02）、台球03（TQ03）、台球04（TQ04）');
    expect(x.rows.find((r) => r[1] === '休息大厅')![8]).toBe('待补充');
    expect(x.rows.find((r) => r[1] === '轰趴房（70㎡）')!.slice(4, 7)).toEqual(['999/6小时', '1599/12小时', '']);
  });

  it('导出再导回得到同样的配置，差异为空', () => {
    const x = exportRoomPriceTable({ groups });
    const back = parseRoomPriceTableGrid([{ row: 1, cells: [x.title] }, { row: 2, cells: x.header }, ...x.rows.map((cells, i) => ({ row: i + 3, cells }))]);
    expect(back.ok).toBe(true);
    expect(back.skipped).toEqual([]);
    expect(snapshotOfTable(back)).toEqual(groups);
    const d = diffRoomPriceTable({ groups, inUse: [] }, back);
    expect([d.newRows, d.changedCells, d.newRooms, d.movedRooms, d.renamedRooms, d.disabledRooms, d.blocked]).toEqual([[], [], [], [], [], [], []]);
    // 板块写了的也来回不丢
    const withDept = groups.map((g) => ({ ...g, department: g.name === '客房' ? ('leisure' as const) : g.department }));
    const x2 = exportRoomPriceTable({ groups: withDept });
    const back2 = parseRoomPriceTable(
      x2.header,
      x2.rows.map((cells, i) => ({ row: i + 2, cells })),
    );
    expect(snapshotOfTable(back2)).toEqual(withDept);
  });

  it('每种收法写回三格再读回来是同一个', () => {
    for (const r of rowsOf(p)) {
      const c = planCells(r.plan!);
      const again = parseRoomPriceTable(HEADER, [{ row: 2, cells: [r.group, r.rawName, String(r.capacity ?? ''), '', c.start, c.hour, c.cap, r.remark, 'X901'] }]);
      expect(rowsOf(again)[0]!.plan, r.name).toEqual(r.plan);
    }
    const massage = rowNamed(p, '双人按摩房').plan!;
    expect([1905, 1990, 9900, 5].map((hourPrice) => planCells({ ...massage, hourPrice }).hour)).toEqual(['19.05', '19.9', '99', '0.05']);
  });
});

describe('SKU 编码列（5d-3，JG27）', () => {
  const p = parseRoomPriceTableGrid(gridOf(SHOP));
  const codes = suggestedRoomCodes(p);
  // 系统里每一行都有了编码：FX0001、FX0002……
  const groups = snapshotOfTable(p, codes).map((g, gi) => ({ ...g, rows: g.rows.map((r, ri) => ({ ...r, skuCode: `FX${String(gi * 10 + ri + 1).padStart(4, '0')}` })) }));
  const exported = exportRoomPriceTable({ groups });
  const nameCol = exported.header.indexOf('房间名称');
  const skuCol = exported.header.indexOf('SKU编码');
  const regrid = (rows: string[][]) => parseRoomPriceTableGrid([{ row: 1, cells: [exported.title] }, { row: 2, cells: exported.header }, ...rows.map((cells, i) => ({ row: i + 3, cells }))]);

  it('导出带编码；导回不改的差异为空', () => {
    expect(exported.rows[0]![skuCol]).toBe('FX0001');
    const d = diffRoomPriceTable({ groups, inUse: [] }, regrid(exported.rows), codes);
    expect([d.newRows, d.changedCells, d.movedRooms, d.disabledRows, d.blocked]).toEqual([[], [], [], [], []]);
  });

  it('在 Excel 里改了名字：按编码对上同一行，记「房间名称」改了，房间不算移动、不新建也不停用', () => {
    const rows = exported.rows.map((r) => [...r]);
    const i = rows.findIndex((r) => r[nameCol] === '四人足浴包房');
    rows[i]![nameCol] = '四人足浴大包';
    const d = diffRoomPriceTable({ groups, inUse: [] }, regrid(rows), codes);
    expect(d.changedCells).toEqual([expect.objectContaining({ field: '房间名称', before: '四人足浴包房', after: '四人足浴大包' })]);
    expect([d.newRows, d.movedRooms, d.disabledRows, d.blocked]).toEqual([[], [], [], []]);
  });

  it('编码改坏了、对不上、用了两次的要先改表', () => {
    const rows = exported.rows.map((r) => [...r]);
    rows[0]![skuCol] = 'FX9999';
    rows[2]![skuCol] = rows[1]![skuCol]!;
    const d = diffRoomPriceTable({ groups, inUse: [] }, regrid(rows), codes);
    expect(d.ok).toBe(false);
    expect(d.blocked.map((b) => b.reason).join('\n')).toMatch(/FX9999 对不上/);
    expect(d.blocked.map((b) => b.reason).join('\n')).toMatch(/用了两次/);
    const bad = rows.map((r) => [...r]);
    bad[0]![skuCol] = '甲1';
    expect(regrid(bad).issues.some((x) => /SKU 编码「甲1」写法不对/.test(x.message))).toBe(true);
  });
});

describe('导入框里改格子（店主 2026-12-18：上传有问题在流程里解决）', () => {
  const rows = [
    { row: 3, cells: ['按摩房', '单人按摩房', '1', '1', MASSAGE, '88', '499', '', 'M301'] },
    { row: 4, cells: ['', '双人按摩房', '2', '1', '', '128', '699', '', ''] },
  ];

  it('套上改的格子再读：漏填的补上就没有 error；文件没变', () => {
    expect(parseRoomPriceTable(HEADER, rows, 2).ok).toBe(false);
    const fixed = applyRoomPriceTableFixes(HEADER, rows, { '4': { 起开价: MASSAGE, 房号: 'M303' } });
    expect(fixed.badRows).toEqual([]);
    const p = parseRoomPriceTable(fixed.header, fixed.rows, 2);
    expect(p.ok, JSON.stringify(p.issues)).toBe(true);
    expect(p.groups[0]!.rows[1]).toMatchObject({ name: '双人按摩房', rooms: ['M303'] });
    expect(rows[1]!.cells[8]).toBe('');
  });

  it('文件里没有的列补在表头最后，只有改过的行有值；行号不在表里的报出来', () => {
    const short = HEADER.slice(0, 5).concat('房号');
    const fixed = applyRoomPriceTableFixes(short, [{ row: 3, cells: ['按摩房', '单人按摩房', '1', '1', MASSAGE, 'M301'] }], { '3': { '超时每小时/其他时段': '88' }, '9': { 房号: 'X1' } });
    expect(fixed.header).toEqual([...short, '超时每小时/其他时段']);
    expect(fixed.rows[0]!.cells).toEqual(['按摩房', '单人按摩房', '1', '1', MASSAGE, 'M301', '88']);
    expect(fixed.badRows).toEqual([9]);
    // 按别名认列：表头写「房间号」，改「房号」改的是这一列，不另补一列
    const alias = applyRoomPriceTableFixes(['房间类型', '房型', '人数', '起开', '房间号'], [{ row: 2, cells: ['按摩房', '单人按摩房', '1', MASSAGE, ''] }], { '2': { 房号: 'M301' } });
    expect(alias.header).toHaveLength(5);
    expect(alias.rows[0]!.cells[4]).toBe('M301');
    expect(roomPriceTableRowCells(['房间类型', '房型', '人数', 'SKU'], ['按摩房', '单人', '1', 'FX0001'])).toEqual({ 房间类型: '按摩房', 房间名称: '单人', 可入住人数: '1' });
  });
});
