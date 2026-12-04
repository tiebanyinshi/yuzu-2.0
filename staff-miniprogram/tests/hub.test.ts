// 工作台的两个部门模块（员工小程序 1.10.0，店主 2026-12-04；src/utils/hub.ts、src/utils/entries.ts）：
//   · 工作台里「功能模块」一组只有员工食堂、安保巡场两格；饭卡码、跟柚子说不进工作台；柚子信箱在人事；
//   · 模块打不打得开、里面能用哪几样、要不要先开通饭卡；
//   · 一星期用餐人数的表。

import { describe, expect, it } from 'vitest';
import { MEAL_LABELS } from '../../src/shared/canteen';
import type { StaffMpEntryKey } from '../../src/shared/staffmp';
import { entryGroups } from '../src/utils/entries';
import { countTable, HUB_LOCKED, hubView, MEAL_NAMES } from '../src/utils/hub';

const keysOf = (allowed: StaffMpEntryKey[]) => entryGroups(allowed).map((g) => [g.label, g.entries.map((e) => e.label)]);

describe('工作台', () => {
  it('出品部：功能模块里只有员工食堂、安保巡场（锁着的照样有一格）；饭卡码、跟柚子说、扫码核餐、改菜单不单独列', () => {
    const kitchen: StaffMpEntryKey[] = ['canteen', 'canteenHub', 'patrolHubLocked', 'canteenFeedback', 'canteenScan', 'canteenMenuEdit', 'patrolLocked', 'payslips'];
    expect(keysOf(kitchen)).toEqual([
      ['功能模块', ['员工食堂', '安保巡场']],
      ['人事', ['工资条']],
    ]);
  });

  it('柚子信箱放在人事', () => {
    expect(keysOf(['canteenMailbox', 'directory', 'canteenHubLocked'])).toEqual([
      ['功能模块', ['员工食堂']],
      ['人事', ['柚子信箱', '通讯录']],
    ]);
  });

  it('搜「核餐」「巡场记录」找得到所在的模块', () => {
    expect(entryGroups(['canteenHub', 'patrolHub'], '核餐').flatMap((g) => g.entries.map((e) => e.page))).toEqual(['/pages/canteen-hub/index']);
    expect(entryGroups(['canteenHub', 'patrolHub'], '巡场记录').flatMap((g) => g.entries.map((e) => e.page))).toEqual(['/pages/patrol-hub/index']);
  });
});

describe('模块页', () => {
  it('打不开（别的部门）：不列里面的几样，写清楚找谁', () => {
    expect(hubView('canteen', ['canteenHubLocked', 'canteenScan', 'canteenFeedback'])).toEqual({ open: false, rows: [], noCard: false });
    expect(HUB_LOCKED.canteen).toContain('出品部');
    expect(HUB_LOCKED.patrol).toContain('保安部');
  });

  it('打得开：只列有权限的几样；没对上饭卡的提示先开通', () => {
    const v = hubView('canteen', ['canteenHub', 'canteenFeedback', 'canteenScan']);
    expect([v.open, v.noCard, v.rows.map((r) => r.label)]).toEqual([true, false, ['扫码核餐']]);
    expect(hubView('canteen', ['canteenHub']).noCard).toBe(true);
    expect(hubView('patrol', ['patrolHub', 'canteenFeedback', 'patrol', 'patrolLog']).rows.map((r) => r.page)).toEqual(['/pages/patrol/index', '/pages/patrol-log/index']);
    // 总经办：能看记录、不能扫码
    expect(hubView('patrol', ['patrolHub', 'canteenFeedback', 'patrolLog']).rows.map((r) => r.label)).toEqual(['巡场记录']);
  });
});

describe('一星期用餐人数', () => {
  it('餐名与饭堂一样', () => {
    expect(MEAL_NAMES).toEqual(MEAL_LABELS);
  });

  it('一行一天（新的在上，今天、昨天、周几），一列一餐，合计与 7 天合计', () => {
    const t = countTable({
      today: '2026-12-04',
      meals: ['lunch', 'dinner'],
      days: [
        { date: '2026-12-04', counts: { breakfast: 9, lunch: 30, dinner: 12, supper: 0 } },
        { date: '2026-12-03', counts: { breakfast: 0, lunch: 28, dinner: 0, supper: 0 } },
        { date: '2026-12-02', counts: { breakfast: 0, lunch: 25, dinner: 20, supper: 0 } },
      ],
    });
    expect(t.head).toEqual(['午餐', '晚餐']);
    expect(t.rows.map((r) => [r.label, r.cells, r.total, r.today])).toEqual([
      ['今天 12/4', [30, 12], 42, true],
      ['昨天 12/3', [28, 0], 28, false],
      ['周三 12/2', [25, 20], 45, false],
    ]);
    expect([t.sum, t.sumTotal]).toEqual([[83, 32], 115]);
  });
});
