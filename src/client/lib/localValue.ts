// 这台设备（浏览器）里记的一个值：偏好、草稿、「结果待确认」的编号都用它。
// 存储可能用不了（无痕窗口、被禁用、存满了）：读出来当没有，写不进去返回 false——
// 偏好、草稿写不进去只是下次不记得；要靠它查回原编号的（发请求以前先存），false 就不能发。

export function readLocal(key: string, mode: 'optional' | 'required' = 'optional'): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    if (mode === 'required') throw new Error('无法读取本机的待确认记录，本次没有提交。请先检查浏览器存储');
    return null;
  }
}

/** 存一个值（null 为删掉）并读回核对 */
export function writeLocal(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return localStorage.getItem(key) === value;
  } catch {
    return false;
  }
}

/** 存的是 JSON：没有、坏了都当没有。本机存储别人改得到，格式由调用方核对 */
export function readLocalJson(key: string): unknown {
  try {
    return JSON.parse(readLocal(key) ?? 'null');
  } catch {
    return null;
  }
}
