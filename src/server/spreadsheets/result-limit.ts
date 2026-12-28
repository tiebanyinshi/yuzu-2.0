// 共享字符串在文件里只存一次，跨进程按每次出现发送。读表的结果还可能有多张表、按行重复的提示和图片。
// 发送前按展开后的大小估算，避免先序列化出一个巨大的 Buffer。对象和二进制在高级序列化里可以复用引用。
import { unprocessable } from '../lib/errors';

export function checkReadResult(result: unknown): void {
  let remaining = 64 * 1024 * 1024;
  // 这次同步遍历结束即释放；遍历期间整份结果本来就要留给进程间发送。
  const seen = new Set<object>();
  function count(value: unknown): void {
    remaining -= 8;
    if (typeof value === 'string') remaining -= value.length * 2;
    if (value !== null && typeof value === 'object' && !seen.has(value)) {
      seen.add(value);
      remaining -= 24;
      if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) remaining -= value.byteLength;
      else if (Array.isArray(value) || value instanceof Set) {
        for (const item of value) count(item);
      } else if (value instanceof Map) {
        for (const [key, item] of value) {
          count(key);
          count(item);
        }
      } else {
        // 大行逐列核对，避免给每一行额外分配整组键值对。
        const row = value as Record<string, unknown>;
        for (const key of Object.keys(row)) {
          remaining -= key.length * 2;
          count(row[key]);
        }
      }
    }
    if (remaining < 0) throw unprocessable('IMPORT_TOO_LARGE', '表格展开后的内容太多，请分成几份再导入');
  }
  count(result);
}
