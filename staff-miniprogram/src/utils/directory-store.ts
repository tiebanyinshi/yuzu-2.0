// 通讯录的一份缓存（1.15.0）：通讯录页、员工资料页、消息页搜同事共用。手机号按看的人打码，换了人登录就作废。

import type { Directory } from '../../../src/shared/oa-directory';
import { call } from './api';

let dir: Directory | null = null;
let owner = 0;
let loading: Promise<Directory> | null = null;

/** 现在手里的那份（可能是旧的；没取过、换了人的为 null） */
export function cachedDirectory(staffId: number): Directory | null {
  return owner === staffId ? dir : null;
}

/** 取一份新的（同时只发一个请求） */
export function loadDirectory(staffId: number): Promise<Directory> {
  if (owner !== staffId) {
    dir = null;
    owner = staffId;
    loading = null;
  }
  if (!loading) {
    const mine = staffId;
    loading = call<Directory>('GET', '/oa/directory')
      .then((d) => {
        if (owner === mine) dir = d;
        return d;
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}
