// WCP 个人资料与头像（店主 2026-12-06 CH1、CH6，docs/PENDING_DECISIONS.md）：员工小程序「我的 → 个人资料」与网页 WCP「我的」共用。

/** 本人的资料（只读：有误找人事在后台改） */
export interface MyProfile {
  staffId: number;
  name: string;
  empNo: string | null;
  /** 部门：从最上级到本部门（例：深圳市汤崎酒店管理有限公司 → 汤崎·汤泉生活 → 前厅部）；没有部门为空 */
  departmentPath: string[];
  /** 岗位（系统岗位） */
  positionName: string;
  /** 职务（职位字典）与职级；没填为空 */
  jobTitleName: string | null;
  grade: string | null;
  phone: string | null;
  hireDate: string | null;
  /** 能进的门店 */
  stores: string[];
  /** 头像（CH1）；没换过为空，页面画姓名头像 */
  avatarUrl: string | null;
}

/** 换头像：PUT /api/oa/me/avatar（图片先传成附件；小程序先裁成 1:1）。恢复成姓名头像：DELETE /api/oa/me/avatar */
export interface AvatarInput {
  imageId: number;
}
export interface AvatarResult {
  avatarUrl: string | null;
}
