// 门口终端的刷脸（8.3.87，店主 2026-12-05「先扫码打卡和人脸都有」，docs/FACE_V2.md 第 11 节）：扫码名单右边一块摄像头画面。
// 8.4.x 自动刷脸（店主 2026-12-06「怎么还要点击，能改成自动检测人脸自动打卡吗」，第 11.2 节）：
//   · 浏览器里跑找脸模型（face-detector.ts），有人站到跟前、站定了就自己抓几帧交给门店系统认人，不用点；
//     认出来和扫码一样进名单、播报；自动的没认出来不进名单（没录脸的同事本来就是来扫码的），只在这一块写一条字。
//   · 分情况播报（店主 2026-12-07「分不同情况提示和播报不同语音提醒」，FV22 改、FV25、FV26，第 11.3 节）：没看清、画面晃、
//     不止一个人时提醒一句再认一次；认完还是认不出念「没认出来，请扫饭卡码」；不在开饭时间照样找脸，有人站到跟前念一次
//     「现在不是开饭时间」。每个人每种结果只念一次，路过、太远的不念；不念员工名字。
//   · 找脸加载不了（老浏览器）、或在这台终端上把「自动」关了：照旧点「刷脸」。自动开着时按钮还在（「手动刷脸」）。
//   · 插了不止一个摄像头（双目摄像头的彩色、红外两个镜头会是两个）：「换摄像头」挑彩色的那个，这台终端记住。
//   · 摄像头打不开（店主 2026-12-07，商米终端的 QQ 浏览器上「摄像头打不开」，WebRTC 测试页却能开）：按浏览器给的错误分开写原因
//     （没给权限、被别的应用占着、没找到、断开了），带上错误名与浏览器内核版本；带尺寸、朝向要求开不了的再不带要求开一次；
//     加「重新打开摄像头」按钮——有的浏览器只在点过屏幕以后才让网页用摄像头，原来打不开只能拔插摄像头重试。
//   · 还是打不开（店主 2026-12-09，同一台终端写出 NotAllowedError，「重新打开摄像头」是一个白块、看不见字，第 11.5 节）：
//     按钮自己写明底色与字色；点它时在点按的这一下里直接申请摄像头（不等页面重画）；没给权限的再查浏览器记着的网站权限，
//     记成「拒绝」的写明要去网站设置里改，网站权限已允许的写明去查系统给浏览器的相机权限；网站权限改成允许时自己重开。
// 画面只交给门店系统、终端上不存。摄像头要 https（或本机）才能开；打不开时这一块写明原因，扫码照旧。

import { useEffect, useRef, useState } from 'react';
import { Camera, ScanFace, SwitchCamera } from 'lucide-react';
import { CANTEEN_FACE, CANTEEN_FACE_AUTO, type CanteenFaceMiss } from '@shared/canteen-terminal';
import { cn } from '../../lib/utils';
import { faceMissVoice, type ScanVoiceKey } from '../../canteen-kit/scan-voice';
import { autoResult, autoRetrying, autoSettle, autoStart, autoStep, primeKey, type AutoHint, type AutoOutcome } from './face-auto';
import { startFaceDetector } from './face-detector';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 拍一张：长边 640、摄像头原样的画面（预览才镜像），只画到画布上；交之前再压成 JPEG（jpegOf） */
function snap(video: HTMLVideoElement): HTMLCanvasElement {
  const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}
/** JPEG（base64，不带前缀） */
function jpegOf(canvas: HTMLCanvasElement): string {
  const url = canvas.toDataURL('image/jpeg', 0.8);
  return url.slice(url.indexOf(',') + 1);
}
/** 站定时先拍好的第一帧最多用多久以前的（站着等上一位认完的，太久以前那张不用，重拍两帧） */
const PRIME_MAX_AGE_MS = 2000;

/** 秒：一位小数（不到 0.1 秒的写两位） */
const sec = (ms: number) => (ms < 100 ? (ms / 1000).toFixed(2) : (ms / 1000).toFixed(1));
/**
 * 上一位用了多久（8.4.x，第 11.6 节，店主 2026-12-10「顺畅到0.1秒」）：站到跟前到出结果、其中认人（交给门店系统到回来）、找一次脸。
 * 写在画面下面一行小字，在终端上就看得到慢在哪一段（纯函数，用例里核对）
 */
export function speedText(t: { standMs: number; recognizeMs: number; detectMs: number | null }): string {
  const parts = [`认人 ${sec(t.recognizeMs)} 秒`];
  if (t.detectMs !== null) parts.push(`找脸每次 ${Math.round(t.detectMs)} 毫秒`);
  return `上一位 ${sec(t.standMs)} 秒出结果（${parts.join(' · ')}）`;
}

type CamState = 'starting' | 'ready' | 'unsupported' | 'denied';

/**
 * 摄像头打不开的原因：没给权限的分三种——blocked 浏览器记着「不让本网站用」、system 网站权限是允许的却还是不让（系统没给浏览器相机权限）、
 * denied 别的（没问就拒了、问了没点允许）；busy 被别的应用占着、missing 没找到、ended 用着用着断开了、other 别的
 */
export type CameraTrouble = 'blocked' | 'system' | 'denied' | 'busy' | 'missing' | 'ended' | 'other';
/** 没给权限的错误名；老内核的旧名字也认 */
const NOT_ALLOWED = new Set(['NotAllowedError', 'PermissionDeniedError', 'SecurityError']);
/**
 * 按 getUserMedia 失败时浏览器给的错误名分（纯函数，用例里核对）；老内核的旧名字（PermissionDeniedError 等）也认。
 * permission 是浏览器记着的本网站摄像头权限（Permissions API 查到的 granted / denied / prompt；查不了是空）
 */
export function cameraTrouble(name: string, permission = ''): Exclude<CameraTrouble, 'ended'> {
  if (NOT_ALLOWED.has(name)) return permission === 'denied' ? 'blocked' : permission === 'granted' ? 'system' : 'denied';
  switch (name) {
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'busy';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'missing';
    default:
      return 'other';
  }
}
const TROUBLE_TEXT: Record<CameraTrouble, string> = {
  blocked: '浏览器记住了「不让本网站用摄像头」：到浏览器的网站设置里把本网站的摄像头改成允许（或清除本网站的权限），再点「重新打开摄像头」',
  system: '本网站的摄像头权限是允许的，浏览器还是用不了：到安卓「设置 → 应用」里给这个浏览器打开相机权限，再点「重新打开摄像头」',
  denied: '浏览器没让用摄像头：点「重新打开摄像头」，浏览器问能不能用摄像头时点「允许」',
  busy: '摄像头被别的应用占着：关掉别的在用摄像头的页面或应用，再点「重新打开摄像头」',
  missing: '没找到摄像头：检查摄像头插好了没有，再点「重新打开摄像头」',
  ended: '摄像头断开了：检查摄像头插好了没有（插回来会自己重开）',
  other: '摄像头打不开：点「重新打开摄像头」再试一次',
};
/** 错误名：标准的是 DOMException，老内核给的是带 name 的普通对象 */
function errorName(e: unknown): string {
  return e && typeof e === 'object' && 'name' in e && typeof e.name === 'string' ? e.name : '';
}
/** 浏览器记着的本网站摄像头权限；老内核没有 Permissions API、不认 camera 的回空 */
async function cameraPermission(): Promise<PermissionStatus | null> {
  try {
    return (await navigator.permissions?.query({ name: 'camera' as PermissionName })) ?? null;
  } catch {
    return null;
  }
}
const PERMISSION_TEXT: Record<string, string> = { granted: '网站权限：允许', denied: '网站权限：拒绝', prompt: '网站权限：要问' };
/** 摄像头打不开时写在那一块最底下的一行（纯函数，用例里核对）：错误名 · 网站权限 · 浏览器内核，排查用 */
export function troubleDetail(name: string, permission: string, ua: string): string {
  return [name, PERMISSION_TEXT[permission] ?? '', browserCore(ua)].filter(Boolean).join(' · ');
}
/** 浏览器内核（摄像头打不开时写在那一块里，排查老终端用；纯函数，用例里核对）：「Chrome 74」，QQ 浏览器的 X5 内核加一句 */
export function browserCore(ua: string): string {
  const chrome = /Chrome\/(\d+)/.exec(ua)?.[1];
  const parts = [chrome ? `Chrome ${chrome}` : ''];
  if (/\bTBS\/\d+/.test(ua)) parts.push('X5 内核');
  const qq = /MQQBrowser\/([\d.]+)/.exec(ua)?.[1];
  if (qq) parts.push(`QQ 浏览器 ${qq}`);
  return parts.filter(Boolean).join(' · ');
}
/** 找脸：off 没开（自动关着、不在开饭时间、摄像头没好）、loading 加载中、on 在找、failed 这台终端跑不了 */
type DetectorState = 'off' | 'loading' | 'on' | 'failed';

/** 这一块底下那条字：页面交回来的结果（认出来、已打过、没认出来、出错） */
export interface FaceShown {
  tone: 'ok' | 'already' | 'miss' | 'error';
  text: string;
}
/** 交帧以后页面回的：结果算哪一种（自动刷脸据此决定还要不要再认），以及这一块写什么 */
export interface FaceOutcome {
  kind: AutoOutcome;
  shown: FaceShown | null;
  /** 没认出来的原因（kind 为 miss 时）：自动刷脸据此决定提醒哪一句 */
  reason?: CanteenFaceMiss;
}

/** 这台终端记住的两样：自动刷脸开没开（默认开）、用哪个摄像头 */
const AUTO_PREF = 'yuzu_canteen_terminal_face_auto';
const CAMERA_PREF = 'yuzu_canteen_terminal_camera';
function readPref(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writePref(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // 存不了就这一次有效
  }
}

/** 记住的摄像头：编号之外也记名字与第几个——有的浏览器清过数据、重开以后编号会变 */
export interface CameraPref {
  id: string;
  label: string;
  index: number;
}
function readCameraPref(): CameraPref | null {
  try {
    const p = JSON.parse(readPref(CAMERA_PREF) ?? 'null') as Partial<CameraPref> | null;
    return p && typeof p.id === 'string' && typeof p.label === 'string' && typeof p.index === 'number' ? { id: p.id, label: p.label, index: p.index } : null;
  } catch {
    return null;
  }
}

/**
 * 记住的那个摄像头现在是名单里的哪一个（纯函数，用例里核对）：先按编号；编号对不上的按名字（只有一个叫这名字的才算）；
 * 名字一样的有几个（双目摄像头两路同名）时按原来排第几个。找不到回 null（用浏览器默认的）
 */
export function sameCamera<T extends { deviceId: string; label: string }>(list: T[], pref: CameraPref | null): T | null {
  if (!pref) return null;
  const byId = list.find((c) => c.deviceId === pref.id);
  if (byId) return byId;
  if (!pref.label) return null;
  const named = list.filter((c) => c.label === pref.label);
  if (named.length === 1) return named[0]!;
  const at = list[pref.index];
  return at && named.includes(at) ? at : null;
}

/** 打开摄像头：记住的那个优先，开不了用默认的；带尺寸、朝向要求开不了的不带要求再开一次 */
interface OpenedCamera {
  stream: MediaStream;
  list: MediaDeviceInfo[];
}
const CAMERA_SIZE = { width: { ideal: 640 }, height: { ideal: 480 } };
const notAllowed = (e: unknown) => NOT_ALLOWED.has(errorName(e));
/**
 * 第一次申请摄像头是同步发出的（async 函数在第一个 await 之前同步执行）：点「重新打开摄像头」时在点按的这一下里调用，
 * 浏览器认得这是点出来的申请（有的浏览器只在点过以后才问「是否允许」）
 */
async function openCamera(cameraPref: { current: CameraPref | null }): Promise<OpenedCamera> {
  const md = navigator.mediaDevices;
  const openOne = (id?: string) => md.getUserMedia({ video: id ? { deviceId: { exact: id }, ...CAMERA_SIZE } : { facingMode: 'user', ...CAMERA_SIZE }, audio: false });
  const idOf = (s: MediaStream) => s.getVideoTracks()[0]?.getSettings().deviceId;
  const pref = cameraPref.current;
  // 记住的那个摄像头不在了（拔了、换了）：用默认的；没给权限的不再换着试（免得接连问两次）
  const keep = (e: unknown) => {
    if (notAllowed(e)) throw e;
    return null;
  };
  // 带尺寸、朝向要求开不了的（有的老内核、外接 USB 摄像头认不了这些要求）：不带要求再开一次
  let s =
    (pref ? await openOne(pref.id).catch(keep) : null) ??
    (await openOne().catch((e: unknown) => {
      if (notAllowed(e)) throw e;
      return md.getUserMedia({ video: true, audio: false });
    }));
  // 给了权限以后才拿得到摄像头的名字
  const list = (await md.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'videoinput' && d.deviceId);
  // 记住的那个换了编号（浏览器清过数据）：按名字找回来，编号记成新的
  const found = pref && idOf(s) !== pref.id ? sameCamera(list, pref) : null;
  if (pref && found && found.deviceId !== idOf(s)) {
    const again = await openOne(found.deviceId).catch(() => null);
    if (again) {
      s.getTracks().forEach((t) => t.stop());
      s = again;
    }
  }
  if (pref && found && idOf(s) === found.deviceId) {
    cameraPref.current = { ...pref, id: found.deviceId, index: list.indexOf(found) };
    writePref(CAMERA_PREF, JSON.stringify(cameraPref.current));
  }
  return { stream: s, list };
}

const HINT_TEXT: Record<AutoHint, string> = {
  none: '站到摄像头前，自动刷脸',
  far: '请靠近一点',
  many: '画面里不止一个人：请一个一个来',
  hold: '请看镜头…',
  busy: '正在认，请看镜头…',
  done: '认不出就扫饭卡码',
};
const TONE_STYLE: Record<FaceShown['tone'], string> = {
  ok: 'bg-pine text-paper',
  already: 'bg-yuzu-soft text-ink',
  miss: 'bg-clay text-paper',
  error: 'bg-ember-soft text-ink',
};

/**
 * busy：上一笔还在认；open：现在是开饭时间（不是的话照样找脸、不抓帧，有人站到跟前念一次）；closedText：不在开饭时间写的那条字；
 * onFrames 交帧（auto 为真是自动抓的），由页面发请求、进名单、播报，回这一块要写的结果；
 * onSay：自动刷脸要念的一句（不在开饭时间、不止一个人、没认出来的几种）
 */
export function FacePanel({
  busy,
  open,
  closedText,
  onFrames,
  onSay,
  onWarm,
}: {
  busy: boolean;
  open: boolean;
  closedText: string;
  onFrames: (frames: string[], auto: boolean) => Promise<FaceOutcome>;
  onSay: (key: ScanVoiceKey) => void;
  /** 叫门店系统先把认人的模型备好（开饭时间里画面有脸就叫，CANTEEN_FACE_AUTO.warmEveryMs 最多一次） */
  onWarm: () => void;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const [cam, setCam] = useState<CamState>('starting');
  /** 打不开时：哪一种、浏览器给的错误名、浏览器记着的网站权限 */
  const [trouble, setTrouble] = useState<{ kind: CameraTrouble; name: string; permission: string } | null>(null);
  /** 点「重新打开摄像头」时在点按里发出的那次申请，交给下面重开摄像头的那一段接着用 */
  const handoff = useRef<Promise<OpenedCamera> | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const cameraPref = useRef<CameraPref | null>(readCameraPref());
  /** 摄像头插拔了、换了一个：重开一次 */
  const [plug, setPlug] = useState(0);
  const [autoOn, setAutoOn] = useState(() => readPref(AUTO_PREF) !== 'off');
  const [detector, setDetector] = useState<DetectorState>('off');
  const [hint, setHint] = useState<AutoHint>('none');
  const [shown, setShown] = useState<FaceShown | null>(null);
  const [speed, setSpeed] = useState<string | null>(null);
  const auto = useRef(autoStart());
  const pausedUntil = useRef(0);
  // 找脸的循环只起一次，里面要读最新的值
  const live = useRef({ busy, capturing, open, onFrames, onSay, onWarm });
  live.current = { busy, capturing, open, onFrames, onSay, onWarm };

  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
      setCam('unsupported');
      return;
    }
    let stream: MediaStream | null = null;
    let stopped = false;
    let permission: PermissionStatus | null = null;
    // 在网站设置里把摄像头改成允许了：自己重开
    const onPermission = () => {
      if (!stopped && permission?.state === 'granted') setPlug((n) => n + 1);
    };
    setCam('starting');
    setTrouble(null);
    const opening = handoff.current ?? openCamera(cameraPref);
    handoff.current = null;
    void opening
      .then(async ({ stream: s, list }) => {
        if (stopped) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        // 摄像头被拔掉：这一块写「摄像头打不开」，插回来（devicechange）再开
        s.getVideoTracks()[0]?.addEventListener('ended', () => {
          if (stopped) return;
          setTrouble({ kind: 'ended', name: '', permission: '' });
          setCam('denied');
        });
        if (video.current) {
          video.current.srcObject = s;
          // 很老的内核 play() 不回 Promise
          await Promise.resolve(video.current.play()).catch(() => undefined);
        }
        if (stopped) return;
        setCameras(list);
        setCam('ready');
      })
      .catch(async (e: unknown) => {
        if (stopped) return;
        const name = errorName(e);
        // 没给权限的：查浏览器记着的网站权限，分清是「记住了拒绝」还是没问就拒了
        const status = notAllowed(e) ? await cameraPermission() : null;
        if (stopped) return;
        setTrouble({ kind: cameraTrouble(name, status?.state), name, permission: status?.state ?? '' });
        setCam('denied');
        if (status?.addEventListener) {
          permission = status;
          status.addEventListener('change', onPermission);
        }
      });
    return () => {
      stopped = true;
      permission?.removeEventListener('change', onPermission);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [plug]);

  // 插拔摄像头：没开着的重开一次；开着的只更新名单（不打断正在用的画面）
  const camRef = useRef(cam);
  camRef.current = cam;
  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => {
      if (camRef.current !== 'ready') setPlug((n) => n + 1);
      else
        void md
          .enumerateDevices()
          .then((all) => setCameras(all.filter((d) => d.kind === 'videoinput' && d.deviceId)))
          .catch(() => undefined);
    };
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, []);

  /**
   * 抓几帧交给页面（手动、自动同一条路）。first：自动刷脸站定时先拍好的第一帧（有的话这一刻只再拍一帧，不用再隔一会儿）；
   * 没有的拍一帧、隔 intervalMs 再拍
   */
  const capture = async (isAuto: boolean, first?: HTMLCanvasElement): Promise<FaceOutcome | null> => {
    const v = video.current;
    if (!v || !v.videoWidth) return null;
    setCapturing(true);
    live.current.capturing = true;
    try {
      const shots = first ? [first, snap(v)] : [snap(v)];
      while (shots.length < CANTEEN_FACE.frames) {
        await wait(CANTEEN_FACE.intervalMs);
        shots.push(snap(v));
      }
      return await live.current.onFrames(shots.map(jpegOf), isAuto);
    } finally {
      setCapturing(false);
    }
  };

  // 自动刷脸：找脸 → 站定 → 抓帧。自动关着、摄像头没好时不起找脸（省电、省内存）；不在开饭时间照样找脸（有人来了念一次），不抓帧
  const detecting = cam === 'ready' && autoOn;
  useEffect(() => {
    if (!detecting) {
      setDetector((d) => (d === 'failed' ? d : 'off'));
      return;
    }
    let stopped = false;
    let timer = 0;
    let stop: (() => void) | null = null;
    setDetector('loading');
    auto.current = autoStart();
    setHint('none');
    setShown(null);
    setSpeed(null);
    void startFaceDetector().then((det) => {
      if (stopped) {
        det?.stop();
        return;
      }
      if (!det) {
        setDetector('failed');
        return;
      }
      stop = det.stop;
      setDetector('on');
      let lastSeen = Date.now();
      let lastWarm = 0;
      /** 找一次脸用多久（毫秒，滑动平均）：写进「上一位用了多久」那一行 */
      let detectMs: number | null = null;
      /** 站定时先拍好的第一帧：哪一刻的（primeKey）、什么时候拍的 */
      let prime: { key: string; at: number; shot: HTMLCanvasElement } | null = null;
      const fire = async (subjectId: number, first: HTMLCanvasElement | undefined, standSince: number) => {
        setShown(null);
        const t0 = Date.now();
        const outcome = await capture(true, first).catch((): FaceOutcome => ({ kind: 'error', shown: null }));
        if (stopped) return;
        const now = Date.now();
        if (outcome && outcome.kind !== 'error') setSpeed(speedText({ standMs: now - standSince, recognizeMs: now - t0, detectMs }));
        const kind = outcome?.kind ?? 'error';
        if (kind === 'error') pausedUntil.current = now + CANTEEN_FACE_AUTO.errorPauseMs;
        const mine = auto.current.subject?.id === subjectId;
        auto.current = autoResult(auto.current, subjectId, kind, now);
        // 没认出来：还要再认的，能照着改的提醒一句；认完了还是认不出，请扫饭卡码。人已经走了的不念
        if (kind === 'miss' && mine && outcome?.reason) {
          const key = faceMissVoice(outcome.reason, autoRetrying(auto.current, subjectId) ? 'retry' : 'final');
          if (key) live.current.onSay(key);
        }
        // 人已经走了、换了下一位：上一位的结果不写在这一块（认出来的在名单里）
        if (mine || kind === 'error') setShown(outcome?.shown ?? null);
      };
      const tick = async () => {
        let delay: number = CANTEEN_FACE_AUTO.detectMs;
        try {
          const v = video.current;
          const t0 = performance.now();
          const frame = v && !document.hidden ? await det.detect(v) : null;
          if (stopped) return;
          // 慢的终端找一次脸要得久：隔得开一点，找脸最多占四成时间
          delay = Math.max(delay, Math.round((performance.now() - t0) * 1.5));
          if (frame && v) {
            const now = Date.now();
            detectMs = detectMs === null ? frame.ms : detectMs * 0.8 + frame.ms * 0.2;
            const before = auto.current.subject?.id;
            const step = autoStep(auto.current, frame, now, !live.current.busy && !live.current.capturing && now >= pausedUntil.current, live.current.open);
            auto.current = step.state;
            if (step.say) live.current.onSay(step.say === 'closed' ? 'closed' : 'faceOne');
            // 换了人、人走了：上一位的结果收起来（出错歇着的那条留着）
            if (step.state.subject?.id !== before && now >= pausedUntil.current) setShown(null);
            setHint(step.hint);
            const key = primeKey(step.state);
            if (step.fire !== null) {
              // 拍那一张以后人没动过（还是那一刻）、不太久：拿它当第一帧
              const first = prime && prime.key === key && now - prime.at <= PRIME_MAX_AGE_MS ? prime.shot : undefined;
              prime = null;
              void fire(step.fire, first, step.state.subject?.seenSince ?? now);
            } else if (step.hint === 'hold' && live.current.open && key && prime?.key !== key) {
              // 等站定：先拍好第一帧（人一挪就重拍）
              prime = { key, at: now, shot: snap(v) };
            } else if (!key) prime = null;
            // 开饭时间里画面有脸（远的也算，人正走过来）：叫门店系统先把认人的模型备好
            if (frame.faces.length && live.current.open && now - lastWarm >= CANTEEN_FACE_AUTO.warmEveryMs) {
              lastWarm = now;
              live.current.onWarm();
            }
            // 画面里有脸（远的也算）就不算闲着：人走过来时已经在勤着找
            if (step.state.subject || frame.faces.length) lastSeen = now;
            else if (now - lastSeen > CANTEEN_FACE_AUTO.idleAfterMs) delay = CANTEEN_FACE_AUTO.idleDetectMs;
          }
        } catch {
          // 这一轮取不到画面：跳过，循环不能断（断了就再也不自动刷了）
          if (stopped) return;
        }
        timer = window.setTimeout(() => void tick(), delay);
      };
      void tick();
    });
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stop?.();
    };
    // capture 每次渲染都是新的，但只用到稳定的 ref 与 setState：循环只跟着 detecting 起停
  }, [detecting]);

  const shoot = async () => {
    if (cam !== 'ready' || busy || capturing) return;
    const outcome = await capture(false).catch(() => null);
    // 手动刷过了：跟前这个人自动的不再认（等他走开）
    auto.current = autoSettle(auto.current, Date.now());
    if (outcome) setShown(outcome.shown);
  };
  // 结果那条字：自动刷脸时留到这个人走开（循环里收）；跟前没人、或没开自动时过几秒自己收
  const autoRunning = detector === 'on';
  useEffect(() => {
    if (!shown || (autoRunning && auto.current.subject)) return;
    const t = window.setTimeout(() => setShown(null), 6000);
    return () => window.clearTimeout(t);
  }, [shown, autoRunning]);

  const toggleAuto = () => {
    const next = !autoOn;
    writePref(AUTO_PREF, next ? null : 'off');
    setAutoOn(next);
    setShown(null);
  };
  const nextCamera = () => {
    const at = cameras.findIndex((c) => c.deviceId === currentCamera?.deviceId);
    const index = (at + 1) % cameras.length;
    const next = cameras[index];
    if (!next) return;
    cameraPref.current = { id: next.deviceId, label: next.label, index };
    writePref(CAMERA_PREF, JSON.stringify(cameraPref.current));
    setPlug((n) => n + 1);
  };
  const activeId = (video.current?.srcObject as MediaStream | null)?.getVideoTracks()[0]?.getSettings().deviceId;
  const currentCamera = cameras.find((c) => c.deviceId === activeId) ?? sameCamera(cameras, cameraPref.current) ?? cameras[0];

  /** 重新打开摄像头：在点按的这一下里就发出申请（不等页面重画），再让上面那一段接着用 */
  const reopen = () => {
    if (typeof navigator.mediaDevices?.getUserMedia === 'function' && window.isSecureContext) {
      const opening = openCamera(cameraPref);
      // 万一上面那一段没接着用（页面已经关了）：失败不报到控制台
      opening.catch(() => undefined);
      handoff.current = opening;
    }
    setPlug((n) => n + 1);
  };

  const working = busy || capturing;
  // 底下那条字：结果 > 不在开饭时间 > 找脸的提示
  const strip: { text: string; style: string } | null =
    cam !== 'ready'
      ? null
      : shown
        ? { text: shown.text, style: TONE_STYLE[shown.tone] }
        : !autoOn
          ? null
          : !open
            ? { text: closedText, style: 'bg-ink/70 text-paper' }
            : detector === 'loading'
              ? { text: '自动刷脸准备中…', style: 'bg-ink/70 text-paper' }
              : autoRunning
                ? { text: working ? HINT_TEXT.busy : HINT_TEXT[hint], style: 'bg-ink/70 text-paper' }
                : null;
  const ring = shown?.tone === 'ok' ? 'border-pine' : autoRunning && open && (hint === 'hold' || hint === 'busy') ? 'border-yuzu' : 'border-paper/70';

  return (
    <aside
      className="flex w-[560px] shrink-0 flex-col gap-4 rounded-3xl border border-line bg-card p-6"
      data-testid="terminal-face"
      data-cam={cam}
      data-cam-trouble={cam === 'denied' ? (trouble?.kind ?? 'other') : undefined}
      data-auto={!autoOn ? 'off' : detector}
      data-hint={autoRunning ? hint : undefined}
    >
      <div className="flex items-center gap-3">
        <ScanFace className="size-9 text-pine" aria-hidden />
        <p className="text-[28px] font-bold">刷脸核餐</p>
        <button
          type="button"
          role="switch"
          aria-checked={autoOn}
          onClick={toggleAuto}
          className={cn(
            'tap relative ml-auto flex h-12 items-center gap-3 rounded-full border px-5 text-[18px] font-semibold transition-colors',
            autoOn ? 'border-pine bg-pine-tint text-pine' : 'border-line-strong text-ink-2',
          )}
          data-testid="terminal-face-auto"
        >
          <span className={cn('size-3 rounded-full', autoOn ? 'bg-pine' : 'bg-ink-4')} aria-hidden />
          {autoOn ? '自动刷脸 · 开' : '自动刷脸 · 关'}
        </button>
      </div>
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-ink">
        {/* 预览镜像（像照镜子）；交的帧是原样的 */}
        <video ref={video} muted playsInline className={cn('size-full -scale-x-100 object-cover', cam !== 'ready' && 'invisible')} />
        {cam !== 'ready' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center text-paper" data-testid="terminal-face-cam-note">
            <Camera className="size-14 opacity-70" aria-hidden />
            <p className="text-[22px] font-semibold" data-testid="terminal-face-cam-text">
              {cam === 'starting' ? '正在打开摄像头…' : cam === 'denied' ? TROUBLE_TEXT[trouble?.kind ?? 'other'] : '这台终端打不开摄像头（要用 https 打开门店系统）'}
            </p>
            {cam === 'denied' && (
              <button type="button" onClick={reopen} className="tap relative h-14 rounded-xl bg-paper px-8 text-[20px] font-bold text-ink" data-testid="terminal-face-cam-retry">
                重新打开摄像头
              </button>
            )}
            {cam !== 'starting' && <p className="text-[18px] opacity-80">扫饭卡码照常用</p>}
            {cam !== 'starting' && (
              <p className="text-[14px] opacity-60" data-testid="terminal-face-cam-detail">
                {troubleDetail(trouble?.name ?? '', trouble?.permission ?? '', navigator.userAgent)}
              </p>
            )}
          </div>
        )}
        {cam === 'ready' && <div className={cn('pointer-events-none absolute inset-[12%_22%] rounded-[50%] border-4 transition-colors', ring)} />}
        {strip && (
          <p className={cn('absolute inset-x-0 bottom-0 px-4 py-3 text-center text-[24px] leading-tight font-bold', strip.style)} aria-live="polite" data-testid="terminal-face-status">
            {strip.text}
          </p>
        )}
      </div>
      {autoRunning && speed && (
        <p className="-mt-2 text-[15px] text-ink-3" data-testid="terminal-face-speed">
          {speed}
        </p>
      )}
      {cam === 'ready' && cameras.length > 1 && (
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 truncate text-[18px] text-ink-2" data-testid="terminal-face-camera">
            摄像头 {Math.max(1, cameras.findIndex((c) => c.deviceId === currentCamera?.deviceId) + 1)} / {cameras.length}
            {currentCamera?.label ? ` · ${currentCamera.label}` : ''}
          </p>
          <button
            type="button"
            onClick={nextCamera}
            disabled={working}
            className="tap relative flex h-12 shrink-0 items-center gap-2 rounded-xl border border-line-strong px-5 text-[18px] font-semibold disabled:opacity-40"
            data-testid="terminal-face-camera-next"
          >
            <SwitchCamera className="size-5" aria-hidden />
            换摄像头
          </button>
        </div>
      )}
      <button
        type="button"
        disabled={cam !== 'ready' || working}
        onClick={() => void shoot()}
        className={cn('tap relative rounded-2xl font-black disabled:opacity-40', autoRunning ? 'h-16 border-2 border-pine text-[26px] text-pine' : 'h-24 bg-pine text-[34px] text-paper')}
        data-testid="terminal-face-shoot"
      >
        {autoRunning ? '手动刷脸' : capturing && !busy ? '请看镜头…' : busy ? '正在认…' : '刷脸'}
      </button>
      <p className="text-[18px] leading-relaxed text-ink-2" data-testid="terminal-face-help">
        {autoRunning
          ? '站到摄像头前、正对镜头、摘下口罩，认出来就自动核餐，不用点。只认已经在「人脸录入」里录好、同意了食堂刷脸的同事；认不出就扫饭卡码。'
          : `${detector === 'failed' && autoOn ? '这台终端跑不了自动刷脸，请点「刷脸」。' : ''}正对摄像头、摘下口罩，点「刷脸」后别动一下（约半秒）。只认已经在「人脸录入」里录好、同意了食堂刷脸的同事；认不出就扫饭卡码。`}
      </p>
    </aside>
  );
}
