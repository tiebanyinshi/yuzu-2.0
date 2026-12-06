// 个人资料（员工小程序 1.15.0，店主 2026-12-06 确认的「聊天与个人资料」预览：「我的」只改这一处，点自己的卡片进来）：
// 姓名、工号、部门（带上级路径）、岗位、手机号、门店，只读；有误找人事在后台改。数据是「我是谁」与通讯录里自己那一条。
// 换头像、入职日期、职务职级等门店系统加了接口（GET /api/oa/me/profile、PUT /api/oa/me/avatar，已请主线做）再接。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import { initialOf } from '../../utils/format';
import type { ProfileRow } from '../../utils/directory';
import { profileRows } from '../../utils/directory';
import { cachedDirectory, loadDirectory } from '../../utils/directory-store';
import { requireMe } from '../../utils/guard';
import { largeTextOn } from '../../utils/prefs';

let me: StaffMpMe | null = null;

Page({
  data: {
    large: false,
    ready: false,
    name: '',
    initial: '',
    sub: '',
    rows: [] as ProfileRow[],
  },

  onLoad() {
    this.setData({ large: largeTextOn() });
  },

  async onShow() {
    me = await requireMe();
    if (!me) return;
    this.render();
    try {
      await loadDirectory(me.staff.id);
      this.render();
    } catch {
      // 通讯录没取到：先显示「我是谁」里有的
    }
  },

  render() {
    if (!me) return;
    this.setData({
      ready: true,
      name: me.staff.displayName,
      initial: initialOf(me.staff.displayName),
      sub: [me.staff.department, me.staff.positionTitle].filter(Boolean).join(' · '),
      rows: profileRows(me, cachedDirectory(me.staff.id)),
    });
  },
});
