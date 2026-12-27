// 房号解析与大厅/业态判断辅助函数单元用例（原房间价格工作表 2026-12-19 已整合到「CRM 设置 → 房间 → 价格表」）。
// 不要数据库。
import { expect } from 'vitest';
import { test } from './steps';
import { floorHintsOf, roomCodesNoFour, roomCodesOf, roomLabelsOf } from '../src/server/spreadsheets/price-catalog/parse';
import { isLobbyBusinessType } from '../src/shared/room-center';
import { businessTypeOfName } from '../src/shared/room-types';

test('房号的读法', async ({ step }) => {
  await step('区间展开出来的记下来（尾号 4 只去区间里的）；按楼层写的房号认出第几层', () => {
    const r = roomCodesOf('S301-S305 Q304');
    expect(r.codes).toEqual(['S301', 'S302', 'S303', 'S304', 'S305', 'Q304']);
    expect([...r.fromRange]).toEqual(['S301', 'S302', 'S303', 'S304', 'S305']);
    const f = floorHintsOf('2楼：V999、V888 4楼：V777、V666、V555');
    expect(Object.fromEntries(f)).toEqual({ V999: 2, V888: 2, V777: 4, V666: 4, V555: 4 });
    expect(floorHintsOf('3楼餐厅旁 S301-S303').size).toBe(0);
    expect(Object.fromEntries(floorHintsOf('开瓶费另算；3层：R01-R02'))).toEqual({ R01: 3, R02: 3 });
  });
  await step('尾号 4：区间里的不算，明写的照算；设备号那种百位是 4 的照算', () => {
    expect(roomCodesNoFour('M301-M315 Q304')).toEqual(['M301', 'M302', 'M303', 'M305', 'M306', 'M307', 'M308', 'M309', 'M310', 'M311', 'M312', 'M313', 'M315', 'Q304']);
    expect(roomCodesNoFour('C401-C406')).toEqual(['C401', 'C402', 'C403', 'C405', 'C406']);
  });
  await step('备注里「名字：房号」：分房型、记几人间；楼层不算名字', () => {
    expect(roomLabelsOf('SPA房:S301-S339；头疗:S328—S336（8间）')).toEqual([
      { label: 'SPA房', codes: roomCodesNoFour('S301-S339') },
      { label: '头疗', codes: ['S328', 'S329', 'S330', 'S331', 'S332', 'S333', 'S335', 'S336'] },
    ]);
    expect(roomLabelsOf('按摩中式房：M301-M303\n按摩泰式房：M305、M306')).toEqual([
      { label: '按摩中式房', codes: ['M301', 'M302', 'M303'] },
      { label: '按摩泰式房', codes: ['M305', 'M306'] },
    ]);
    expect(roomLabelsOf('单人间：S301-S302 双人间：S303')).toEqual([
      { label: '单人间', codes: ['S301', 'S302'] },
      { label: '双人间', codes: ['S303'] },
    ]);
    expect(roomLabelsOf('2楼：V999、V888 4楼：V777')).toEqual([]);
    expect(roomLabelsOf('开瓶费：白酒800元/支(500ml)；房:S301')).toEqual([]);
    expect(roomLabelsOf('头疗:S328-S329 2楼:V999')).toEqual([{ label: '头疗', codes: ['S328', 'S329'] }]);
  });
  await step('「大厅电竞」这类放在大厅里的娱乐不是休息大厅的床位（能设台位）；休息大厅、大堂照旧是', () => {
    expect(['大厅电竞', '大厅台球', '大堂网咖', '大厅棋牌'].filter(isLobbyBusinessType)).toEqual([]);
    expect(['休息大厅', '大厅', '大堂休息区', '休息厅', '男宾大堂'].every(isLobbyBusinessType)).toBe(true);
  });
  await step('新房间的业态：房型名里含常用业态的用它，不含的用房型名', () =>
    expect(['spa房', '按摩房', '足浴情侣房', '客房', '棋牌房', '餐饮包房'].map(businessTypeOfName)).toEqual(['SPA', '按摩', '足浴', '客房', '棋牌房', '餐饮包房']),
  );
});
