// 人脸 2.0（员工小程序 1.13.0，店主 2026-12-05「小程序的人脸录入能不要做成3张照片吗？做成市面上比较成熟的转头那个……中间有语音提示」
// 「打卡时候要验证人脸，但是不用转头，就是直接刷脸」；主线 8.3.84，docs/FACE_V2.md 第 10 节）：
//   · 拍摄脚本（纯函数，tests/face-capture.test.ts 核对）：与网页 src/client/features/oa/FaceCapture.tsx 一样的提示与时间——
//     录入：「请正对镜头」1.8 秒抓 start → 每个动作「请慢慢向左 / 右转头」1.3 秒后每 0.35 秒抓 1 帧共 3 帧 →「请再正对镜头」1.5 秒抓 end；
//     打卡：「请正对镜头」0.9 秒抓 start → 0.5 秒抓 end（不转头）。
//   · 抓帧：<camera> 的 takePhoto（不镜像：服务端按不镜像的画面判左右）→ 压成长边 640 的 JPEG → base64（每帧不超过 200KB）。
//   · 小程序只能 import type 主线 src/shared，下面两样照抄 src/shared/oa-face.ts，用例逐个核对一模一样。

import type { FaceChallengeFrame, LivenessAction } from '../../../src/shared/oa-face';

/** 照抄 oa-face.ts 的 LIVENESS_ACTION_PROMPTS */
export const LIVENESS_ACTION_PROMPTS: Record<LivenessAction, string> = { left: '慢慢向左转头', right: '慢慢向右转头' };
/** 照抄 oa-face.ts 的 LIVENESS_CAPTURE */
export const LIVENESS_CAPTURE = { framesPerAction: 3, intervalMs: 350, leadMs: 700, maxFrameBytes: 200000 } as const;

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

/** 录入要说的几句（开拍前先请插件转好语音，免得说晚了） */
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

function takePhoto(camera: WechatMiniprogram.CameraContext): Promise<string> {
  return new Promise((resolve, reject) => {
    camera.takePhoto({
      quality: 'normal',
      selfieMirror: false,
      success: (r) => resolve(r.tempImagePath),
      fail: (e) => reject(new Error(e.errMsg || '拍不了照')),
    });
  });
}

function imageInfo(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => wx.getImageInfo({ src, success: (r) => resolve({ width: r.width, height: r.height }), fail: (e) => reject(new Error(e.errMsg)) }));
}

function compress(src: string, width: number, quality: number): Promise<string> {
  return new Promise((resolve, reject) => wx.compressImage({ src, quality, compressedWidth: width, success: (r) => resolve(r.tempFilePath), fail: (e) => reject(new Error(e.errMsg)) }));
}

/** 抓一帧：拍一张（不镜像）→ 长边 640 的 JPEG → base64；超过 200KB 的再压一次 */
export async function grabFrame(camera: WechatMiniprogram.CameraContext): Promise<string> {
  const raw = await takePhoto(camera);
  const { width, height } = await imageInfo(raw);
  const fs = wx.getFileSystemManager();
  for (const quality of [80, 60, 40]) {
    const path = await compress(raw, compressedWidthOf(width, height), quality);
    const data = fs.readFileSync(path, 'base64') as string;
    if (base64Bytes(data) <= LIVENESS_CAPTURE.maxFrameBytes) return data;
  }
  throw new Error('照片太大，请换个光线好的地方再来');
}

/** 按脚本提示、抓帧（say 由页面出字幕与语音）；抓不到的帧整次作废 */
export async function runScript(camera: WechatMiniprogram.CameraContext, script: readonly CaptureStep[], say: (text: string) => void, alive: () => boolean): Promise<FaceChallengeFrame[]> {
  const frames: FaceChallengeFrame[] = [];
  for (const step of script) {
    if (step.say) say(step.say);
    await wait(step.waitMs);
    if (!alive()) throw new Error('拍摄中断了');
    if (step.grab !== null) frames.push({ step: step.grab, data: await grabFrame(camera) });
  }
  return frames;
}
