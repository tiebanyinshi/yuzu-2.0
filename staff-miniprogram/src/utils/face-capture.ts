// 人脸 2.0 采集引擎（稳定增强版 · 「先拍后压」）：
//   · 人脸录入（runEnrollCapture）：采用 100% 原生 <camera> + takePhoto（零 VisionKit 原生回调死锁、零离屏 Canvas 卡死），
//     「先拍后压」（先按脚本连续拍完 8 张原图、单帧偶发异常自动补拍 1 次，拍摄期绝不压缩读盘，保持语音和转头节奏丝滑），
//     拍完后立刻关闭镜头切入核对阶段再逐帧压缩为长边 640 JPEG 并清理临时文件；全部原生回调均带 8 秒超时兜底；
//   · 刷脸打卡（runScript / grabFrame）：保留兼容（pages/punch/index.ts 共用），并修复本地错误被 messageOf 吞掉的问题；
//   · 交帧接口（submitChallengeFrames）：独立 30 秒超时 + 弱网按同一 challengeId 幂等重试一次，附带脱敏设备与采集模式摘要。

import type { FaceChallengeFrame, FaceChallengeResult, LivenessAction } from '../../../src/shared/oa-face';
import { apiError, call, isOffline } from './api';
import type { VoiceKey } from './speech';

/** 照抄 oa-face.ts 的 LIVENESS_ACTION_PROMPTS */
export const LIVENESS_ACTION_PROMPTS: Record<LivenessAction, string> = { left: '慢慢向左转头', right: '慢慢向右转头' };
/** 照抄 oa-face.ts 的 LIVENESS_CAPTURE */
export const LIVENESS_CAPTURE = { framesPerAction: 3, intervalMs: 350, leadMs: 700, maxFrameBytes: 200000 } as const;

/** 交帧接口超时（毫秒，对齐网页端 30 秒，弱网与模型冷启动不误判超时） */
export const FACE_FRAMES_TIMEOUT_MS = 30000;

/** 脚本的一步：先说（字幕 + 语音，空 = 不说），再等多久，再抓不抓帧 */
export interface CaptureStep {
  say: string;
  waitMs: number;
  grab: FaceChallengeFrame['step'] | null;
}

/** 一次拍摄按什么顺序提示、抓帧（与网页一样） */
export function captureScript(purpose: 'enroll' | 'punch', actions: readonly LivenessAction[]): CaptureStep[] {
  const out: CaptureStep[] = [{ say: '请正对镜头', waitMs: purpose === 'enroll' ? 1800 : 900, grab: 'start' }];
  actions.forEach((action, i) => {
    out.push({ say: `请${LIVENESS_ACTION_PROMPTS[action]}`, waitMs: LIVENESS_CAPTURE.leadMs + 600, grab: i });
    for (let k = 1; k < LIVENESS_CAPTURE.framesPerAction; k += 1) out.push({ say: '', waitMs: LIVENESS_CAPTURE.intervalMs, grab: i });
  });
  if (purpose === 'enroll') out.push({ say: '请再正对镜头', waitMs: 1500, grab: 'end' });
  else out.push({ say: '', waitMs: 500, grab: 'end' });
  return out;
}

/** 录入要说的几句（不重复；本地语音包按文本映射） */
export function scriptPhrases(purpose: 'enroll' | 'punch', actions: readonly LivenessAction[]): string[] {
  const said = captureScript(purpose, actions)
    .map((s) => s.say)
    .filter(Boolean);
  if (purpose === 'enroll') said.push('录好了', '没录好，请再来一次');
  return said.filter((s, i) => said.indexOf(s) === i);
}

/** 压缩后的宽：长边 640（本来就不到 640 的不放大） */
export function compressedWidthOf(width: number, height: number): number {
  const long = Math.max(width, height);
  if (long <= 640) return width;
  return Math.max(1, Math.round((width * 640) / long));
}

/** base64 解出来有多少字节 */
export const base64Bytes = (b64: string): number => Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);

/** 拍摄、交帧时门店系统回的错误码 → 要不要清掉这次拍摄重来 */
export const FACE_RETAKE_CODES = ['FACE_QUALITY', 'FACE_CHALLENGE_INVALID', 'FACE_CHALLENGE_USED', 'FACE_CHALLENGE_EXPIRED', 'FACE_MISMATCH'];

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const NATIVE_OP_TIMEOUT_MS = 8000;

/** 脱敏设备摘要（仅机型、系统与微信基础库版本，供服务端排查特定机型兼容问题） */
export function deviceSummary(): string {
  try {
    const d = wx.getDeviceInfo();
    const appBase = typeof wx.getAppBaseInfo === 'function' ? wx.getAppBaseInfo() : null;
    const sdk = appBase && appBase.SDKVersion ? ` wx/${appBase.SDKVersion}` : '';
    return `staffmp ${d.brand || ''} ${d.model || ''} ${d.system || ''}${sdk}`.replace(/\s+/g, ' ').trim().slice(0, 120);
  } catch {
    return 'staffmp';
  }
}

/** 开拍前先核对并申请相机权限，避免权限弹窗和倒计时同时抢跑 */
export function ensureCameraPermission(): Promise<'ok' | 'denied'> {
  return new Promise((resolve) => {
    wx.getSetting({
      success: (res) => {
        const cur = res.authSetting['scope.camera'];
        if (cur === true) return resolve('ok');
        if (cur === false) return resolve('denied');
        wx.authorize({
          scope: 'scope.camera',
          success: () => resolve('ok'),
          fail: () => resolve('denied'),
        });
      },
      fail: () => resolve('ok'),
    });
  });
}

function unlinkQuiet(paths: readonly string[]): void {
  if (!paths.length) return;
  try {
    const fs = wx.getFileSystemManager();
    for (let i = 0; i < paths.length; i++) {
      try {
        fs.unlinkSync(paths[i]!);
      } catch {
        // 清理临时文件失败不影响主流程
      }
    }
  } catch {
    // 忽略
  }
}

function withTimeout<T>(task: (done: (v: T) => void, fail: (e: unknown) => void) => void, code: string, timeoutMsg: string, ms = NATIVE_OP_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(apiError(code, timeoutMsg, 0));
    }, ms);
    const done = (v: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    };
    const fail = (e: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    };
    try {
      task(done, fail);
    } catch (e) {
      fail(e);
    }
  });
}

function takePhoto(camera: WechatMiniprogram.CameraContext): Promise<string> {
  return withTimeout(
    (resolve, reject) => {
      camera.takePhoto({
        quality: 'normal',
        selfieMirror: false,
        success: (r) => resolve(r.tempImagePath),
        fail: (e) => reject(apiError('CAMERA_CAPTURE', `拍照失败，请检查相机是否被占用或重试（${e.errMsg || 'camera'}）`, 0)),
      });
    },
    'CAMERA_CAPTURE',
    '相机拍照响应超时，请关闭占用相机的其他应用后重试',
  );
}

/** 拍照带 1 次快速补拍：部分安卓机连拍偶发失败时自动重试，不让整次白录 */
async function takePhotoSafe(camera: WechatMiniprogram.CameraContext, alive: () => boolean): Promise<string> {
  try {
    return await takePhoto(camera);
  } catch (firstErr) {
    if (!alive()) throw apiError('CAPTURE_ABORTED', '拍摄已中断', 0);
    await wait(180);
    if (!alive()) throw apiError('CAPTURE_ABORTED', '拍摄已中断', 0);
    try {
      return await takePhoto(camera);
    } catch {
      throw firstErr;
    }
  }
}

function imageInfo(src: string): Promise<{ width: number; height: number }> {
  return withTimeout(
    (resolve, reject) => {
      wx.getImageInfo({
        src,
        success: (r) => resolve({ width: r.width, height: r.height }),
        fail: (e) => reject(apiError('CAMERA_CAPTURE', `读取照片信息失败，请重试（${e.errMsg || 'image'}）`, 0)),
      });
    },
    'CAMERA_CAPTURE',
    '读取照片信息超时，请重试',
  );
}

function compress(src: string, width: number, quality: number): Promise<string> {
  return withTimeout(
    (resolve, reject) => {
      wx.compressImage({
        src,
        quality,
        compressedWidth: width,
        success: (r) => resolve(r.tempFilePath),
        fail: (e) => reject(apiError('CAMERA_CAPTURE', `压缩照片失败，请重试（${e.errMsg || 'compress'}）`, 0)),
      });
    },
    'CAMERA_CAPTURE',
    '压缩照片超时，请重试',
  );
}

/** 把一张临时照片压成长边 640 的 JPEG → base64（超过 200KB 自动降质重压） */
async function compressPhotoToBase64(rawPath: string): Promise<string> {
  const { width, height } = await imageInfo(rawPath);
  const fs = wx.getFileSystemManager();
  const temps: string[] = [];
  try {
    for (const quality of [80, 60, 40]) {
      const path = await compress(rawPath, compressedWidthOf(width, height), quality);
      if (path !== rawPath) temps.push(path);
      const data = fs.readFileSync(path, 'base64') as string;
      if (base64Bytes(data) <= LIVENESS_CAPTURE.maxFrameBytes) return data;
    }
    throw apiError('PHOTO_TOO_LARGE', '照片体积过大，请换光线均匀的地方重试', 0);
  } finally {
    unlinkQuiet(temps);
  }
}

/** 抓一帧（刷脸打卡共用）：拍一张（不镜像）→ 长边 640 的 JPEG → base64 */
export async function grabFrame(camera: WechatMiniprogram.CameraContext): Promise<string> {
  const raw = await takePhoto(camera);
  try {
    return await compressPhotoToBase64(raw);
  } finally {
    unlinkQuiet([raw]);
  }
}

/** 按脚本提示、抓帧（刷脸打卡共用）；抓不到的帧整次作废 */
export async function runScript(camera: WechatMiniprogram.CameraContext, script: readonly CaptureStep[], say: (text: string) => void, alive: () => boolean): Promise<FaceChallengeFrame[]> {
  const frames: FaceChallengeFrame[] = [];
  for (const step of script) {
    if (step.say) say(step.say);
    await wait(step.waitMs);
    if (!alive()) throw apiError('CAPTURE_ABORTED', '拍摄已中断', 0);
    if (step.grab !== null) frames.push({ step: step.grab, data: await grabFrame(camera) });
  }
  return frames;
}

// ───────── 人脸录入「先拍后压」增强定时采集 ─────────

export type EnrollGuideDirection = 'front' | 'left' | 'right';

export interface EnrollGuideState {
  stepIndex: number;
  totalSteps: number;
  direction: EnrollGuideDirection;
  title: string;
  hint: string;
  aligned: boolean;
  progress: number;
}

export interface EnrollCaptureCallbacks {
  alive: () => boolean;
  onGuide: (g: EnrollGuideState) => void;
  onVoice: (key: VoiceKey) => void;
  onEncoding: (statusText?: string) => void;
}

export interface EnrollCaptureResult {
  frames: FaceChallengeFrame[];
  mode: 'timer';
}

/**
 * 增强定时抓拍（「先拍后压」）：
 *   · 先按脚本只调 takePhoto 留住临时路径（单帧异常自动补拍 1 次），绝不在拍摄过程中做压缩读盘，保持节奏稳定；
 *   · 全部拍完立刻切到「正在核对」阶段卸载摄像头，再统一逐帧压缩编码并清理临时文件。
 */
export async function runEnrollCapture(camera: WechatMiniprogram.CameraContext, actions: readonly LivenessAction[], cb: EnrollCaptureCallbacks): Promise<EnrollCaptureResult> {
  const script = captureScript('enroll', actions);
  const rawFrames: Array<{ step: FaceChallengeFrame['step']; path: string }> = [];
  const totalSteps = actions.length + 2;
  let stepIndex = 0;

  try {
    for (let i = 0; i < script.length; i++) {
      const s = script[i]!;
      if (s.say) {
        let direction: EnrollGuideDirection = 'front';
        let voice: VoiceKey = 'front';
        let hint = '请把脸移到圆框正中，保持光线充足';
        if (s.say.indexOf('左') >= 0) {
          direction = 'left';
          voice = 'left';
          hint = '请慢慢向左稍微转头（约 20° 即可）';
          stepIndex = actions.indexOf('left') + 1;
        } else if (s.say.indexOf('右') >= 0) {
          direction = 'right';
          voice = 'right';
          hint = '请慢慢向右稍微转头（约 20° 即可）';
          stepIndex = actions.indexOf('right') + 1;
        } else if (s.say.indexOf('再正对') >= 0) {
          direction = 'front';
          voice = 'back';
          hint = '转回正面，稳住一下就完成了';
          stepIndex = totalSteps - 1;
        } else {
          stepIndex = 0;
        }
        cb.onGuide({
          stepIndex,
          totalSteps,
          direction,
          title: s.say,
          hint,
          aligned: true,
          progress: Math.min(95, Math.round(((stepIndex + 0.5) / totalSteps) * 100)),
        });
        cb.onVoice(voice);
      }
      await wait(s.waitMs);
      if (!cb.alive()) throw apiError('CAPTURE_ABORTED', '拍摄已中断', 0);
      if (s.grab !== null) {
        const path = await takePhotoSafe(camera, cb.alive);
        rawFrames.push({ step: s.grab, path });
      }
    }
    if (!cb.alive()) throw apiError('CAPTURE_ABORTED', '拍摄已中断', 0);
    cb.onEncoding(`正在压缩照片（1/${rawFrames.length}）…`);
    const out: FaceChallengeFrame[] = [];
    for (let i = 0; i < rawFrames.length; i++) {
      if (!cb.alive()) throw apiError('CAPTURE_ABORTED', '拍摄已中断', 0);
      if (i > 0) cb.onEncoding(`正在压缩照片（${i + 1}/${rawFrames.length}）…`);
      const item = rawFrames[i]!;
      out.push({ step: item.step, data: await compressPhotoToBase64(item.path) });
    }
    return { frames: out, mode: 'timer' };
  } finally {
    unlinkQuiet(rawFrames.map((r) => r.path));
  }
}

/** 交帧判活体与质量：30 秒超时；若遇弱网超时，利用服务端按 challengeId 幂等自动重试 1 次，避免白拍 */
export async function submitChallengeFrames(
  challengeId: string,
  frames: readonly FaceChallengeFrame[],
  opts: { captureMode?: 'timer'; device?: string; retryDelayMs?: number } = {},
): Promise<FaceChallengeResult> {
  const body: Record<string, unknown> = { frames };
  if (opts.captureMode) body.captureMode = opts.captureMode;
  if (opts.device) body.device = opts.device;
  try {
    return await call<FaceChallengeResult>('POST', `/oa/face/challenge/${challengeId}/frames`, body, undefined, FACE_FRAMES_TIMEOUT_MS);
  } catch (e) {
    if (!isOffline(e)) throw e;
    await wait(opts.retryDelayMs ?? 1200);
    return call<FaceChallengeResult>('POST', `/oa/face/challenge/${challengeId}/frames`, body, undefined, FACE_FRAMES_TIMEOUT_MS);
  }
}
