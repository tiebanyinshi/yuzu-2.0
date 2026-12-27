import { DEFAULT_STORE_TIMEZONE } from '@shared/business-date';
import { clsx, type ClassValue } from 'clsx';

export const cn = (...inputs: ClassValue[]) => clsx(inputs);

/**
 * 生成 UUID v4 作为操作编号。
 * 注意：门店局域网用 http 访问时 crypto.randomUUID 不可用（仅限安全上下文），这里改用 getRandomValues。
 */
export function uuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// 时间按门店时区显示（登录后由会话信息设置；不按这台设备自己的时区，docs/CONVENTIONS.md 第 7 节）
let displayZone = DEFAULT_STORE_TIMEZONE;
/** 页面现在按哪个门店时区显示、算日子（登录后是会话里的门店时区；没登录的页面是缺省的上海） */
export const displayTimeZone = () => displayZone;
let timeFmt: Intl.DateTimeFormat;
let dateTimeFmt: Intl.DateTimeFormat;
let shortDateFmt: Intl.DateTimeFormat;
let dateFmt: Intl.DateTimeFormat;
let clockFmt: Intl.DateTimeFormat;
let fullFmt: Intl.DateTimeFormat;
export function setDisplayTimeZone(timeZone: string) {
  displayZone = timeZone;
  dateFmt = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone });
  timeFmt = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone });
  dateTimeFmt = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone });
  shortDateFmt = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', timeZone });
  clockFmt = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone });
  fullFmt = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone });
}
setDisplayTimeZone(DEFAULT_STORE_TIMEZONE);

/** 一个时刻：接口给的 ISO 字符串、毫秒数或 Date 都行 */
type At = string | number | Date;
/** 钟点，例如 14:05（门店时区） */
export const formatTime = (at: At) => timeFmt.format(new Date(at));
/** 月日和钟点，例如 12/17 14:05（门店时区） */
export const formatDateTime = (at: At) => dateTimeFmt.format(new Date(at));
/** 带年份的日期，例如 2026/10/30（门店时区） */
export const formatDate = (at: At) => dateFmt.format(new Date(at));
/** 今天的只写几点，隔天的带上日期（门店时区） */
export const formatRecent = (at: At, now: At) => (formatDate(at) === formatDate(now) ? formatTime(at) : formatDateTime(at));
/** 带秒的钟点，例如 14:05:33（门店时区；看日志、同步记录用） */
export const formatClock = (at: At) => clockFmt.format(new Date(at));
/** 年月日和带秒的钟点，例如 2026/12/17 14:05:33（门店时区；替原来不写 timeZone 的 toLocaleString） */
export const formatFullDateTime = (at: At) => fullFmt.format(new Date(at));

/** "刚刚" / "12 分钟前" / "3 小时前" / "10月21日" */
export function relativeTime(iso: string | null): string {
  if (!iso) return '暂无记录';
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day} 天前`;
  return shortDateFmt.format(new Date(iso));
}

/** 正在输入框里打字时不响应单键快捷键 */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

const AVATAR_TONES = ['bg-pine-soft text-pine', 'bg-moss-soft text-moss', 'bg-yuzu-soft text-yuzu-deep', 'bg-ember-soft text-ember-deep', 'bg-lake-soft text-lake'];
export const avatarTone = (seed: number) => AVATAR_TONES[seed % AVATAR_TONES.length]!;

/**
 * 把页面上生成的内容存成文件（8.1.3 收拢：原来导入模板、工作台、管家部各写一份）。
 * 挂到页面上再点（有的浏览器不认没挂上的链接的文件名），稍后再收回临时地址（点完马上收回，有的浏览器会存不下）。
 */
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 存一份 CSV（开头带 BOM，Excel 打开中文不乱码）；rows 里的值照原样写，需要转义的调用方自己转 */
export function downloadCsvRows(rows: readonly (readonly string[])[], name: string) {
  downloadBlob(new Blob(['\uFEFF' + rows.map((r) => r.join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), name);
}

export function downloadUrl(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
