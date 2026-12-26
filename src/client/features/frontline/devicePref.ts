/**
 * 记在这台设备（这个浏览器）上的选择：看哪个档口、哪块屏、怎么排……读不到、存不了（无痕窗口、存储关了、存满了）都照样能用，只是下次打开回到默认。
 * 「结果待确认」、退款参考号这些丢不得的不走这里：那些要读回核对
 */
export function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** 存成 JSON 的那几样；没存过、内容坏了为 null */
export function readPrefJson(key: string): unknown {
  try {
    return JSON.parse(readPref(key) ?? 'null');
  } catch {
    return null;
  }
}

/** null 是删掉这一条（回到默认） */
export function savePref(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // 存不了只是不记
  }
}
