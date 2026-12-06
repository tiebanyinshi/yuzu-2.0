// 个人资料（员工小程序 1.15.0，店主 2026-12-06 确认的「聊天与个人资料」预览：「我的」只改这一处，点自己的卡片进来）：只读，有误找人事在后台改。
// 1.17.0（CH1、CH6，主线 #261）：资料取门店系统的 GET /oa/me/profile（姓名、工号、部门路径、岗位、职务、职级、手机号、入职日期、门店）；
// 取不到时照旧用「我是谁」与通讯录里自己那一条。点头像换头像：从相册选或拍一张 → 裁成 1:1（微信的裁图，不支持的手机原图）→
// 先传成附件 → PUT /oa/me/avatar；换过的可以「恢复成名字头像」（POST /oa/me/avatar/reset）。没收到回复的按同一张图再试（不会多换）。

import type { StaffMpMe } from '../../../../src/shared/staffmp';
import type { AvatarResult, MyProfile } from '../../../../src/shared/oa-profile';
import { call, isApiError, isRejected, messageOf } from '../../utils/api';
import { avatarLink, forgetAvatar } from '../../utils/avatar';
import { initialOf } from '../../utils/format';
import type { ProfileRow } from '../../utils/directory';
import { profileRows } from '../../utils/directory';
import { cachedDirectory, loadDirectory } from '../../utils/directory-store';
import { requireMe, toLogin } from '../../utils/guard';
import { choosePhotos, uploadPhoto } from '../../utils/photo';
import { largeTextOn } from '../../utils/prefs';
import { deptText, profileViewRows } from '../../utils/profile';

let me: StaffMpMe | null = null;
let profile: MyProfile | null = null;

/** 裁成 1:1（基础库 2.26 起有；没有或取消的用原图 / 不换） */
function crop(src: string): Promise<string | null> {
  return new Promise((resolve) => {
    const w = wx as unknown as { cropImage?: (o: { src: string; cropScale: string; success: (r: { tempFilePath: string }) => void; fail: (e: { errMsg?: string }) => void }) => void };
    if (typeof w.cropImage !== 'function') return resolve(src);
    w.cropImage({
      src,
      cropScale: '1:1',
      success: (r) => resolve(r.tempFilePath),
      fail: (e) => resolve(/cancel/i.test(String(e.errMsg ?? '')) ? null : src),
    });
  });
}

Page({
  data: {
    large: false,
    ready: false,
    name: '',
    initial: '',
    sub: '',
    avatar: '',
    hasAvatar: false,
    busy: false,
    rows: [] as ProfileRow[],
  },

  onLoad() {
    this.setData({ large: largeTextOn() });
  },

  async onShow() {
    me = await requireMe();
    if (!me) return;
    if (!profile) this.renderFallback();
    try {
      profile = await call<MyProfile>('GET', '/oa/me/profile');
      this.renderProfile();
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      // 门店系统还没有这个接口或没取到：用「我是谁」与通讯录
      try {
        await loadDirectory(me.staff.id);
        this.renderFallback();
      } catch {
        // 通讯录也没取到：先显示「我是谁」里有的
      }
    }
  },

  renderFallback() {
    if (!me) return;
    this.setData({
      ready: true,
      name: me.staff.displayName,
      initial: initialOf(me.staff.displayName),
      sub: [me.staff.department, me.staff.positionTitle].filter(Boolean).join(' · '),
      rows: profileRows(me, cachedDirectory(me.staff.id)),
    });
  },

  async renderProfile() {
    if (!profile) return;
    const p = profile;
    this.setData({
      ready: true,
      name: p.name,
      initial: initialOf(p.name),
      sub: [deptText(p.departmentPath.slice(-1)), p.positionName].filter(Boolean).join(' · '),
      rows: profileViewRows(p),
      hasAvatar: !!p.avatarUrl,
      avatar: '',
    });
    const link = await avatarLink(p.avatarUrl);
    if (profile === p) this.setData({ avatar: link });
  },

  onAvatar() {
    if (this.data.busy || !profile) return;
    const items = ['从相册选', '拍一张', ...(this.data.hasAvatar ? ['恢复成名字头像'] : [])];
    wx.showActionSheet({
      itemList: items,
      success: (r) => {
        const what = items[r.tapIndex];
        if (what === '恢复成名字头像') this.resetAvatar();
        else if (what) this.pickAvatar(what === '拍一张');
      },
    });
  },

  async pickAvatar(camera: boolean) {
    try {
      const [raw] = camera ? await choosePhotos(1, true, true) : await choosePhotos(1, false);
      if (!raw) return;
      const path = await crop(raw);
      if (!path) return;
      this.setData({ busy: true });
      const shot = await uploadPhoto(path, '头像');
      await this.saveAvatar(shot.id);
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      wx.showToast({ title: `头像没换成：${messageOf(e)}`, icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  /** 换成这一张（没收到回复的按同一张再试，不会多换） */
  async saveAvatar(imageId: number): Promise<void> {
    try {
      const r = await call<AvatarResult>('PUT', '/oa/me/avatar', { imageId });
      if (profile) forgetAvatar(profile.avatarUrl);
      if (profile) profile = { ...profile, avatarUrl: r.avatarUrl };
      await this.renderProfile();
      wx.showToast({ title: '头像换好了', icon: 'success' });
    } catch (e) {
      if (isApiError(e) && e.status === 401) return toLogin();
      if (isRejected(e)) {
        wx.showToast({ title: messageOf(e), icon: 'none' });
        return;
      }
      wx.showModal({
        title: '没收到门店系统的回复',
        content: '头像可能已经换好了。用同一张再试一次？',
        confirmText: '再试一次',
        cancelText: '先不了',
        success: (r) => {
          if (r.confirm) this.saveAvatar(imageId);
        },
      });
    }
  },

  resetAvatar() {
    wx.showModal({
      title: '恢复成名字头像？',
      content: '换上的照片会删掉，头像改回名字的第一个字。',
      confirmText: '恢复',
      cancelText: '不了',
      success: async (r) => {
        if (!r.confirm) return;
        this.setData({ busy: true });
        try {
          const res = await call<AvatarResult>('POST', '/oa/me/avatar/reset', {});
          if (profile) forgetAvatar(profile.avatarUrl);
          if (profile) profile = { ...profile, avatarUrl: res.avatarUrl };
          await this.renderProfile();
        } catch (e) {
          if (isApiError(e) && e.status === 401) return toLogin();
          wx.showToast({ title: messageOf(e), icon: 'none' });
        } finally {
          this.setData({ busy: false });
        }
      },
    });
  },
});
