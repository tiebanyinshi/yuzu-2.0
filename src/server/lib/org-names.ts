// 自建部门的名字（8.2.41，docs/V8241_ACCOUNTS.md 第 2 节）：岗位名、部门名在很多地方是同步算的（positionLabel、departmentName），
// 自建部门的名字在库里（org_departments），所以服务端启动时、组织架构读写以后把名字记进 src/shared/positions.ts 的那张表。
// 只用来显示；判断权限、岗位属于哪个部门都不看它。

import { setCustomDepartmentNames } from '@shared/positions';
import type { Db } from '../db';

export async function refreshDepartmentNames(db: Db): Promise<void> {
  setCustomDepartmentNames(await db<{ key: string; name: string }[]>`SELECT key, name FROM org_departments WHERE key ~ '^x[a-z]{9}$'`);
}
