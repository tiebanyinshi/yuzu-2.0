// 页面之间传的小状态：切换到底部标签页（switchTab）不能带参数，先放在这里，目标页 onShow 时取走。

export interface AppData {
  /** 价目表要打开的分类（首页的 TASTE、WELLNESS 用） */
  pricesTab: string | null;
  /** 会籍中心（一级 Tab）要预览的等级 0–5；null 表示打开本人等级 */
  memberLevelGrade: number | null;
  /** 会籍中心（一级 Tab）是否默认展开等级切换胶囊 */
  memberLevelPreview: boolean;
}

export function appData(): AppData {
  return getApp<{ globalData: AppData }>().globalData;
}
