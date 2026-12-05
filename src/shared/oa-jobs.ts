// 职位字典与员工信息导入覆盖（8.3.63，docs/OA_APPROVAL_V2.md 第 7 节；店主 2026-12-05《OA审批流程管理系统开发需求文档》第七章）。
// 职位（job title）与「岗位权限」（staff.position，管权限）分开：职位用于审批人指定、统计，不改权限。

export const JOB_CATEGORIES = [
  { key: 'manage', name: '管理类', hint: '主管、部长、经理：承担团队管理职责，可作为审批节点审批人' },
  { key: 'service', name: '服务类', hint: '服务顾问、技师、接待：面向顾客的一线服务岗位' },
  { key: 'function', name: '职能类', hint: '行政、人事、财务、仓管：后台支持岗位' },
  { key: 'other', name: '其他类', hint: '实习、兼职、临时：按实际用工类型' },
] as const;
export type JobCategory = (typeof JOB_CATEGORIES)[number]['key'];
export const JOB_CATEGORY_KEYS = JOB_CATEGORIES.map((c) => c.key) as [JobCategory, ...JobCategory[]];
export const jobCategoryName = (k: string) => JOB_CATEGORIES.find((c) => c.key === k)?.name ?? k;

export interface JobTitle {
  id: number;
  name: string;
  category: JobCategory;
  parentId: number | null;
  /** 所属部门（部门键），空 = 不限 */
  department: string | null;
  active: boolean;
  sort: number;
  version: number;
  /** 关联了几位员工（有关联的不能删，只能停用） */
  staffCount: number;
}

/** 导入覆盖的表头（手机号必填，其余空着 = 不改） */
export const STAFF_OVERWRITE_COLUMNS = ['手机号', '姓名', '职位', '职级', '工号', '入职日期', '部门', '所属门店', '状态'] as const;
export const STAFF_OVERWRITE_MAX_ROWS = 500;

/** 一行要改的：字段 → [改前, 改后] */
export type OverwriteDiff = Partial<Record<'name' | 'jobTitle' | 'grade' | 'empNo' | 'hireDate', [string | null, string | null]>>;
export const OVERWRITE_FIELD_LABELS: Record<keyof OverwriteDiff, string> = { name: '姓名', jobTitle: '职位', grade: '职级', empNo: '工号', hireDate: '入职日期' };

export interface OverwriteRow {
  row: number;
  phone: string;
  staffId: number | null;
  name: string;
  /** update 覆盖 / same 没有要改的 / unmatched 没匹配到 / error 有问题 */
  kind: 'update' | 'same' | 'unmatched' | 'error';
  diff: OverwriteDiff;
  /** 有问题的原因，或只提醒不拦的（部门、门店、状态与现在不同） */
  errors: string[];
  notes: string[];
  /** 没匹配到的行：原表里的姓名、工号、部门、入职日期（转去批量开通用） */
  raw?: { name: string; empNo: string; department: string; hireDate: string };
}

export interface OverwritePreview {
  fileName: string;
  fileSha256: string;
  rows: OverwriteRow[];
  counts: { update: number; same: number; unmatched: number; error: number };
}

export interface OverwriteBatch {
  id: number;
  fileName: string;
  rowCount: number;
  counts: OverwritePreview['counts'];
  /** 失败、没匹配到的行（下载修正后重导） */
  problems: { row: number; phone: string; message: string }[];
  createdByName: string;
  createdAt: string;
  rolledBackAt: string | null;
  rolledBackByName: string | null;
}
