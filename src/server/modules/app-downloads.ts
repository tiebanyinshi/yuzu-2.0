// 门店应用的公共下载页 /download（店主 2026-12-20，docs/STORE_APPS.md 第 6 节，PENDING_DECISIONS AP7、AP14、AP15）。
//
// 每套实例自己出这一页，内容读同一台的安装包目录（APPS_DIR，默认 app-downloads，也就是 /apps/ 下载的那份），
// 和 Windows 外壳、安卓「柚子门店」查更新用同一份清单：
//   · 安卓：android/latest.json  {package, versionCode, versionName, commit, apks:{<abi>:{file, sha256, size}}}
//   · 小为面板「包房钟控」：room-panel/latest.json  {package, versionCode, versionName, file, sha256, size, notes?, apks?}
//   · Windows：windows/latest.yml（electron-builder generic：version、path、sha512、releaseDate、files[{url, sha512, size}]）
//   · Mac、iPhone、iPad：装成 PWA，只写安装步骤。
// 不用登录、不查库、不读业务数据；清单坏了、文件不在就写「暂未提供」，不出错页。
// 清单里的文件名只认一层的普通文件名（不带 /、\、..），而且要在目录里真有这个文件，免得清单指到目录外面去。
// 页头写这套是哪个实例：测试服、演示这些写明不作数，免得把测试服的装到门店设备上。

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { APP_SHORT_NAMES } from '@shared/app-manifest';
import { INSTANCE_LABELS, type InstanceKind } from '@shared/instance';
import { qrShape, QR_COLORS } from '@shared/qr-svg';

/** 清单文件最大读多少（字节）：正常的只有几百字节 */
const MAX_MANIFEST_BYTES = 64 * 1024;
/** 只有样式，没有脚本、外部图片、字体；应用清单只认本站的（装成 PWA 的设备在这一页添加到主屏幕时读，见 headLinks） */
const CSP = ["default-src 'none'", "style-src 'unsafe-inline'", "img-src 'self' data:", "manifest-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"].join('; ');

/** 安装包文件名：一层、普通字符，不带路径 */
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,159}$/;

export interface AndroidRelease {
  versionName: string;
  versionCode: number | null;
  commit: string | null;
  abi: string;
  file: string;
  url: string;
  size: number;
  sha256: string | null;
}

export interface WindowsRelease {
  version: string;
  releaseDate: string | null;
  file: string;
  url: string;
  size: number;
}

export interface RoomPanelRelease {
  versionName: string;
  versionCode: number | null;
  commit: string | null;
  file: string;
  url: string;
  size: number;
  sha256: string | null;
  notes: string | null;
}

function readSmall(path: string): string | null {
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size > MAX_MANIFEST_BYTES) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** 清单里写的安装包：文件名安全、目录里真有这个普通文件，返回文件大小；否则 null */
function packageSize(dir: string, file: unknown): number | null {
  if (typeof file !== 'string' || !SAFE_FILE.test(file) || file.includes('..')) return null;
  try {
    const st = statSync(join(dir, file));
    return st.isFile() ? st.size : null;
  } catch {
    return null;
  }
}

const shortText = (v: unknown, max = 40): string | null => (typeof v === 'string' && v.trim() !== '' && v.length <= max ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);

/** 安卓：android/latest.json；abi 先挑 arm64-v8a */
export function readAndroidRelease(appsDir: string): AndroidRelease | null {
  const dir = join(appsDir, 'android');
  const text = readSmall(join(dir, 'latest.json'));
  if (text === null) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  const versionName = shortText(m.versionName);
  const apks = m.apks;
  if (!versionName || !apks || typeof apks !== 'object') return null;
  const entries = Object.entries(apks as Record<string, unknown>);
  entries.sort(([a], [b]) => (a === 'arm64-v8a' ? -1 : b === 'arm64-v8a' ? 1 : a.localeCompare(b)));
  for (const [abi, apk] of entries) {
    if (!apk || typeof apk !== 'object' || !/^[a-z0-9_-]{1,20}$/i.test(abi)) continue;
    const a = apk as Record<string, unknown>;
    const size = packageSize(dir, a.file);
    if (size === null) continue;
    const file = a.file as string;
    return {
      versionName,
      versionCode: typeof m.versionCode === 'number' && Number.isInteger(m.versionCode) ? m.versionCode : null,
      commit: typeof m.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(m.commit) ? m.commit : null,
      abi,
      file,
      url: `/apps/android/${encodeURIComponent(file)}`,
      size,
      sha256: typeof a.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(a.sha256) ? a.sha256.toLowerCase() : null,
    };
  }
  return null;
}

/**
 * electron-builder 的 latest.yml 只用到最外一层的「键: 值」，不引进 YAML 库：
 * 缩进的（files 列表）跳过，值去掉两边的引号
 */
export function parseTopLevelYaml(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z][A-Za-z0-9_]*):[ \t]*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2]!.trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    out[m[1]!] = value;
  }
  return out;
}

/** 小为智能面板「包房钟控」：room-panel/latest.json（支持扁平 file/sha256 或 apks.universal） */
export function readRoomPanelRelease(appsDir: string): RoomPanelRelease | null {
  const dir = join(appsDir, 'room-panel');
  const text = readSmall(join(dir, 'latest.json'));
  if (text === null) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  if (m.package !== undefined && m.package !== 'com.tangqi.roompanel') return null;
  const versionName = shortText(m.versionName);
  if (!versionName) return null;
  let fileRaw: unknown = m.file;
  let shaRaw: unknown = m.sha256;
  if (typeof fileRaw !== 'string' && m.apks && typeof m.apks === 'object') {
    const apks = m.apks as Record<string, unknown>;
    const pick = (apks.universal ?? apks['arm64-v8a']) as Record<string, unknown> | undefined;
    if (pick && typeof pick === 'object') {
      fileRaw = pick.file;
      shaRaw = pick.sha256;
    }
  }
  const size = packageSize(dir, fileRaw);
  if (size === null) return null;
  const file = fileRaw as string;
  return {
    versionName,
    versionCode: typeof m.versionCode === 'number' && Number.isInteger(m.versionCode) ? m.versionCode : null,
    commit: typeof m.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(m.commit) ? m.commit : null,
    file,
    url: `/apps/room-panel/${encodeURIComponent(file)}`,
    size,
    sha256: typeof shaRaw === 'string' && /^[0-9a-f]{64}$/i.test(shaRaw) ? shaRaw.toLowerCase() : null,
    notes: shortText(m.notes, 160),
  };
}

/** Windows：windows/latest.yml */
export function readWindowsRelease(appsDir: string): WindowsRelease | null {
  const dir = join(appsDir, 'windows');
  const text = readSmall(join(dir, 'latest.yml'));
  if (text === null) return null;
  const y = parseTopLevelYaml(text);
  const version = shortText(y.version);
  const file = y.path ?? '';
  if (!version) return null;
  const size = packageSize(dir, file);
  if (size === null) return null;
  const date = y.releaseDate && !Number.isNaN(Date.parse(y.releaseDate)) ? y.releaseDate : null;
  return { version, releaseDate: date, file, url: `/apps/windows/${encodeURIComponent(file)}`, size };
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export type DevicePlatform = 'android' | 'windows' | 'mac' | 'ios' | null;

/** 按浏览器标识猜是哪种设备，把那一块排到最前（猜错也只是顺序不同） */
export function guessPlatform(ua: string): DevicePlatform {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Windows/i.test(ua)) return 'windows';
  // iPadOS 的 Safari 默认报成 Mac；分不出来就按 Mac（两边都是 PWA，步骤一起写着）
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  return null;
}

/** 二维码画成内嵌 SVG（固定深色码、白底） */
function qrSvg(text: string): string {
  const qr = qrShape(text, 'M');
  const pad = 3;
  const box = qr.size + pad * 2;
  const eyes = qr.eyes
    .map(
      (e) =>
        `<rect x="${e.x + pad + 0.5}" y="${e.y + pad + 0.5}" width="6" height="6" rx="1.6" fill="none" stroke="${QR_COLORS.eye}" stroke-width="1"/>` +
        `<rect x="${e.x + pad + 2}" y="${e.y + pad + 2}" width="3" height="3" rx="0.8" fill="${QR_COLORS.eye}"/>`,
    )
    .join('');
  return `<svg class="qr" viewBox="0 0 ${box} ${box}" role="img" aria-label="扫码下载安卓安装包"><rect width="${box}" height="${box}" rx="2" fill="${QR_COLORS.paper}"/><g transform="translate(${pad} ${pad})"><path d="${qr.modules}" fill="${QR_COLORS.module}"/></g>${eyes}</svg>`;
}

export interface DownloadPageInput {
  instance: InstanceKind;
  version: string;
  /** 这套门店系统的地址（协议 + 主机），给外壳首次填写、二维码用；认不出时为空 */
  origin: string | null;
  android: AndroidRelease | null;
  windows: WindowsRelease | null;
  roomPanel?: RoomPanelRelease | null;
  platform: DevicePlatform;
}

const MISSING = '<p class="missing">暂未提供，请联系管理员。</p>';

function androidCard(a: AndroidRelease | null, origin: string | null): string {
  const body = a
    ? `<div class="get">
  <div class="get-main">
    <a class="btn" href="${esc(a.url)}" download>下载安卓安装包</a>
    <dl class="meta">
      <div><dt>版本</dt><dd>${esc(a.versionName)}${a.versionCode !== null ? `（${a.versionCode}）` : ''}</dd></div>
      <div><dt>大小</dt><dd>${esc(formatSize(a.size))} · <span class="nw">${esc(a.abi)}</span></dd></div>
      ${a.sha256 ? `<div class="wide"><dt>SHA-256</dt><dd class="mono">${esc(a.sha256)}</dd></div>` : ''}
    </dl>
  </div>
  ${origin ? `<figure class="qr-box">${qrSvg(origin + a.url)}<figcaption>安卓设备扫码下载</figcaption></figure>` : ''}
</div>
<ol class="steps">
  <li>下载后点开安装包；提示「禁止安装未知来源应用」时，按提示允许这个浏览器安装。</li>
  <li>打开「柚子门店」，填门店系统地址${origin ? `（<span class="mono">${esc(origin)}</span>）` : ''}，核对实例名称后确认。</li>
  <li>串口读卡器、机身打印机、摄像头第一次用时按提示允许。以后有新版会自己更新。</li>
</ol>`
    : MISSING;
  return card('android', '安卓设备', '收银一体机、商米机、安卓平板', body);
}

function windowsCard(w: WindowsRelease | null): string {
  const body = w
    ? `<div class="get"><div class="get-main">
  <a class="btn" href="${esc(w.url)}" download>下载 Windows 安装程序</a>
  <dl class="meta">
    <div><dt>版本</dt><dd>${esc(w.version)}</dd></div>
    <div><dt>大小</dt><dd>${esc(formatSize(w.size))}</dd></div>
    ${w.releaseDate ? `<div><dt>发布</dt><dd>${esc(w.releaseDate.slice(0, 10))}</dd></div>` : ''}
  </dl>
</div></div>
<ol class="steps">
  <li>双击安装程序，自动装好并打开，不用选目录。</li>
  <li>第一次运行 Windows 可能提示「Windows 已保护你的电脑」（安装程序没有签名）：点「更多信息」→「仍要运行」。</li>
  <li>填门店系统地址并确认实例。之后开机自动打开，新版在电脑空闲时自己装好。</li>
</ol>`
    : MISSING;
  return card('windows', 'Windows 电脑', '前台收银电脑、后台电脑', body);
}

function roomPanelCard(r: RoomPanelRelease, origin: string | null): string {
  const body = `<div class="get">
  <div class="get-main">
    <a class="btn" href="${esc(r.url)}" download>下载包房钟控安装包</a>
    <dl class="meta">
      <div><dt>版本</dt><dd>${esc(r.versionName)}${r.versionCode !== null ? `（${r.versionCode}）` : ''}</dd></div>
      <div><dt>大小</dt><dd>${esc(formatSize(r.size))} · <span class="nw">32/64 位通用</span></dd></div>
      ${r.notes ? `<div class="wide"><dt>说明</dt><dd>${esc(r.notes)}</dd></div>` : ''}
      ${r.sha256 ? `<div class="wide"><dt>SHA-256</dt><dd class="mono">${esc(r.sha256)}</dd></div>` : ''}
    </dl>
  </div>
  ${origin ? `<figure class="qr-box">${qrSvg(origin + r.url)}<figcaption>扫码下载包房钟控</figcaption></figure>` : ''}
</div>
<ol class="steps">
  <li>专用于小为（品为道）7 寸墙面智能面板，包名 <span class="mono">com.tangqi.roompanel</span>，可直接覆盖旧版。</li>
  <li>首次装机时允许本应用「安装未知应用」权限；登录包房终端号并选择对应房号即可实时联动康美养生与钟房。</li>
  <li>以后每次云端发布新版，面板自动检测并校验更新，无需再交给厂商重新装机。</li>
</ol>`;
  return `<section class="card" id="room-panel" aria-labelledby="room-panel-title">
<header class="card-head"><h2 id="room-panel-title">包房钟控（小为智能面板）</h2><span class="hint">技师房墙面面板 · 1024 × 600</span></header>
${body}
</section>`;
}

/** 「打开门店系统」写成链接：要在门店系统的页面上装，不是在这个下载页上（店主 2026-12-25 现场，见 headLinks） */
const OPEN_STORE = '<a href="/">打开门店系统</a>';

function macCard(): string {
  return card(
    'mac',
    'Mac',
    '不用下载，装成应用',
    `<ol class="steps">
  <li><b>Chrome 或 Edge（推荐，接 TM-T83III 小票机必选）</b>：先${OPEN_STORE}，再点地址栏右边的「安装柚子」图标（或菜单 →「投放、保存和分享」→「安装柚子」）。</li>
  <li><b>不接 USB 小票机的 Mac</b> 也可用 Safari 17 以上：先${OPEN_STORE}，点菜单「文件」→「添加到程序坞」（注意 Safari 会拦截访问本机 127.0.0.1 打印服务）。</li>
  <li>装好以后从程序坞或启动台打开，是一个单独的窗口。系统更新后空闲时自己换成新版。接了 TM-T83III 的 Mac 在终端执行一次「本机打印」页提供的一键安装命令后即可自动识别、自适应半切。</li>
</ol>`,
  );
}

function iosCard(appName: string): string {
  return card(
    'ios',
    'iPhone / iPad',
    '不用下载，添加到主屏幕',
    `<ol class="steps">
  <li>先用 <b>Safari</b> ${OPEN_STORE}（别的浏览器不行）。要在门店系统的页面上添加，不是这个下载页。</li>
  <li>点底部或右上角的「分享」按钮 →「添加到主屏幕」→「添加」。</li>
  <li>从主屏幕的「${esc(appName)}」图标打开，全屏没有地址栏。iPad 暂不支持接串口读卡器。</li>
</ol>`,
  );
}

/**
 * 图标与应用清单（店主 2026-12-25 现场：iPad 在这一页点了「添加到主屏幕」，桌面上不是柚子图标、是个「下」字。
 * 这一页原来不带图标，苹果拿标题「下载门店应用」的第一个字顶上，点开也还是下载页）。
 * · 每种设备都带柚子图标。
 * · 装成 PWA 的设备（iPhone / iPad、Mac）再带门店系统的应用清单：在这一页点了添加到主屏幕、程序坞，
 *   装上的也是门店系统本身（清单的 start_url 是 /），名字按实例取。
 * · 安卓、Windows 不带清单：它们装外壳，免得浏览器在这一页另外提示「安装柚子」。
 */
export function headLinks(instance: InstanceKind, platform: DevicePlatform): string {
  const icons = `<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">`;
  if (platform !== 'ios' && platform !== 'mac') return icons;
  return `${icons}
<link rel="manifest" href="/manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${esc(APP_SHORT_NAMES[instance])}">`;
}

function card(id: Exclude<DevicePlatform, null>, title: string, hint: string, body: string): string {
  return `<section class="card" id="${id}" aria-labelledby="${id}-title">
<header class="card-head"><h2 id="${id}-title">${esc(title)}</h2><span class="hint">${esc(hint)}</span></header>
${body}
</section>`;
}

export function downloadPage(input: DownloadPageInput): string {
  const { instance, platform } = input;
  const label = INSTANCE_LABELS[instance];
  const official = instance === 'prod';
  const cards: Record<Exclude<DevicePlatform, null>, string> = {
    android: androidCard(input.android, input.origin),
    windows: windowsCard(input.windows),
    mac: macCard(),
    ios: iosCard(APP_SHORT_NAMES[instance]),
  };
  const order: Exclude<DevicePlatform, null>[] = ['android', 'windows', 'mac', 'ios'];
  if (platform) order.sort((a, b) => (a === platform ? -1 : b === platform ? 1 : 0));
  const extra = input.roomPanel ? `\n${roomPanelCard(input.roomPanel, input.origin)}` : '';
  const list = order.map((k) => (k === platform ? cards[k].replace('<span class="hint">', '<span class="this">这台设备</span><span class="hint">') : cards[k])).join('\n') + extra;
  const warn = official ? '' : `<p class="warn" role="note"><b>${esc(label)}</b>：这里的应用连的是这套${esc(label.replace(/·.*$/, ''))}，记录不作数。门店正式使用的设备请到正式服下载。</p>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#F6F3EC">
${headLinks(instance, platform)}
<title>下载门店应用 · 柚子${official ? '' : `（${esc(label)}）`}</title>
<style>
  :root { color-scheme: light dark; --paper: #f6f3ec; --card: #fffdf8; --line: #e4ded1; --ink: #1c231f; --ink2: #4a524c; --ink3: #616761; --pine: #24493a; --pine-soft: #dfe9e2; --yuzu: #f2c230; --yuzu-soft: #fcf0c8; --clay: #a54b37; --clay-soft: #f6e0d8; }
  @media (prefers-color-scheme: dark) { :root { --paper: #131714; --card: #1c211d; --line: #2c332d; --ink: #eceee8; --ink2: #bcc1b9; --ink3: #939a91; --pine: #8cc0a4; --pine-soft: #1f2e26; --yuzu-soft: #3a3013; --clay: #e79a85; --clay-soft: #3a211a; } }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body { margin: 0; background: var(--paper); color: var(--ink); font: 15px/1.65 -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; }
  .wrap { max-width: 880px; margin: 0 auto; padding: max(20px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(32px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left)); }
  .top { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 6px; }
  .mark { width: 40px; height: 40px; border-radius: 12px; background: var(--yuzu); color: #1c231f; display: grid; place-items: center; font-weight: 800; font-size: 20px; flex: none; }
  h1 { font-size: 22px; line-height: 1.3; margin: 0; letter-spacing: .01em; }
  .tag { display: inline-block; font-size: 12.5px; font-weight: 700; padding: 2px 10px; border-radius: 999px; background: var(--pine-soft); color: var(--pine); }
  .tag.test { background: var(--clay-soft); color: var(--clay); }
  .sub { color: var(--ink3); margin: 2px 0 16px; font-size: 13.5px; }
  .warn { background: var(--clay-soft); color: var(--clay); border-radius: 12px; padding: 10px 14px; margin: 0 0 16px; font-weight: 600; }
  .grid { display: grid; gap: 14px; grid-template-columns: 1fr; }
  @media (min-width: 760px) { .grid { grid-template-columns: 1fr 1fr; } .grid > .card:first-child { grid-column: 1 / -1; } }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 18px 18px 14px; min-width: 0; }
  .card-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
  h2 { font-size: 17px; margin: 0; }
  .hint { color: var(--ink3); font-size: 13px; }
  .this { font-size: 12px; font-weight: 700; padding: 1px 8px; border-radius: 999px; background: var(--yuzu-soft); color: var(--ink); }
  .get { display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap; }
  .get-main { flex: 1 1 260px; min-width: 0; }
  .btn { display: inline-flex; align-items: center; justify-content: center; min-height: 48px; padding: 0 22px; border-radius: 12px; background: var(--yuzu); color: #1c231f; font-weight: 700; text-decoration: none; font-size: 16px; }
  .btn:hover { background: #e8b51c; }
  .btn:focus-visible { outline: 3px solid var(--pine); outline-offset: 2px; }
  .meta { margin: 12px 0 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 6px 16px; }
  .meta div { min-width: 0; }
  .meta .wide { grid-column: 1 / -1; }
  dt { font-size: 12px; color: var(--ink3); }
  dd { margin: 0; font-variant-numeric: tabular-nums; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; word-break: break-all; }
  .nw { white-space: nowrap; }
  .qr-box { margin: 0; text-align: center; flex: none; }
  .qr { width: 148px; height: 148px; display: block; }
  figcaption { font-size: 12px; color: var(--ink3); margin-top: 4px; }
  .steps { margin: 14px 0 0; padding-left: 1.3em; color: var(--ink2); }
  .steps li { margin: 4px 0; }
  .steps b { color: var(--ink); }
  .steps a { color: var(--pine); font-weight: 700; text-underline-offset: 3px; }
  .steps a:focus-visible { outline: 3px solid var(--pine); outline-offset: 2px; border-radius: 4px; }
  .missing { margin: 4px 0; color: var(--ink3); }
  footer { margin-top: 20px; color: var(--ink3); font-size: 12.5px; }
  @media (max-width: 420px) { .qr-box { display: none; } }
</style>
</head>
<body>
<div class="wrap">
<div class="top"><span class="mark" aria-hidden="true">柚</span><h1>下载门店应用</h1><span class="tag${official ? '' : ' test'}">${esc(label)}</span></div>
<p class="sub">装好后打开的就是这套门店系统，照常用账号登录。应用里不存账号和经营数据。</p>
${warn}
<main class="grid">
${list}
</main>
<footer>门店系统 v${esc(input.version)}${input.origin ? ` · ${esc(input.origin)}` : ''}</footer>
</div>
</body>
</html>
`;
}

/** 门店系统的地址：协议 + 主机（主机名不正常时不写，免得把奇怪的东西写进页面和二维码） */
export function requestOrigin(protocol: string, host: string | undefined): string | null {
  if (!host || (!/^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(host) && !/^\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/.test(host))) return null;
  return `${protocol === 'https' ? 'https' : 'http'}://${host}`;
}

export function registerAppDownloadRoutes(app: FastifyInstance, opts: { appsDir: string; instance: InstanceKind; version: string }): void {
  app.get('/download', async (req, reply) => {
    const html = downloadPage({
      instance: opts.instance,
      version: opts.version,
      origin: requestOrigin(req.protocol, req.host),
      android: readAndroidRelease(opts.appsDir),
      windows: readWindowsRelease(opts.appsDir),
      roomPanel: readRoomPanelRelease(opts.appsDir),
      platform: guessPlatform(String(req.headers['user-agent'] ?? '')),
    });
    reply.header('cache-control', 'no-cache').header('vary', 'User-Agent').header('x-robots-tag', 'noindex, nofollow').header('content-security-policy', CSP).type('text/html; charset=utf-8');
    return html;
  });
}
