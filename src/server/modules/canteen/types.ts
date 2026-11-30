// 员工食堂 · 饭卡身份（核餐、菜单、跟柚子说、巡场、员工小程序用）。
// 8.2.47 停用柚子饭堂网页后，饭卡不再有自己的登录与会话：员工小程序按 staffmp_canteen_links 找到 WCP 账号对上的饭卡，
// 门口终端按扫到的饭卡码找人；这里只是那张饭卡的样子。

import type { CanteenRole } from '@shared/canteen';

export interface CanteenSessionEmployee {
  id: number;
  empNo: string;
  name: string;
  /** 饭卡上旧的饭堂角色（库里的列照旧留着）：8.2.47 起不再给任何职责，职责只看 WCP 岗位权限 */
  role: CanteenRole;
  avatar: string;
  departmentId: number | null;
  codeEpoch: number;
}
