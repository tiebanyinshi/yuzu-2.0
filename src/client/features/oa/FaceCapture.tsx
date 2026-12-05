// 人脸 2.0（docs/FACE_V2.md 第 10 节）：打开前置摄像头的实时画面抓帧交给服务端判，页面只做引导、不在浏览器里判断。
//   · 动态录入（FaceEnrollCapture，店主 2026-12-05「做成市面上比较成熟的转头那个，中间有语音提示」）：
//     语音与字幕提示「请正对镜头」「请慢慢向左转头」「请慢慢向右转头」「请再正对镜头」，按时间抓帧；服务端判活体、挑出正面、向左、向右三帧当录入照片。
//   · 刷脸打卡（FacePunchCapture，店主 2026-12-05「打卡直接刷脸，不用转头」）：正对镜头约 1 秒，抓开头、结尾两帧交给服务端比对。
// 画面预览镜像显示（像照镜子，「向左」就是本人的左边）；交上去的帧不镜像（服务端按不镜像的画面判左右）。
// 摄像头打不开（http、没给权限、没有摄像头）时交给外面处理（onUnavailable）。

import { useEffect, useRef, useState } from 'react';
import { ScanFace } from 'lucide-react';
import { LIVENESS_ACTION_PROMPTS, LIVENESS_CAPTURE, type FaceChallenge, type FaceChallengeFrame, type FaceChallengeResult } from '@shared/oa-face';
import { api, errorMessage } from '../../lib/api';
import { useSpeech } from '../../lib/speech';
import { Button, Notice } from '../../components/ui';

export type FaceCaptureDone = { challengeId: string; result: FaceChallengeResult };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 长边 640 的 JPEG（base64，不带前缀） */
function grab(video: HTMLVideoElement): string {
  const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/jpeg', 0.8);
  return url.slice(url.indexOf(',') + 1);
}

/** 这台设备能不能开前置摄像头的实时画面（要 https 或本机） */
export const liveCameraSupported = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;

/** 一次拍摄：开摄像头 → 领挑战 → 按脚本提示、抓帧 → 交给服务端判 */
function useFaceCapture(purpose: 'enroll' | 'punch', onUnavailable: () => void) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const speech = useSpeech();
  const [phase, setPhase] = useState<'idle' | 'running' | 'checking'>('idle');
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const stop = () => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };
  useEffect(() => stop, []);
  const say = (text: string) => {
    setPrompt(text);
    if (purpose === 'enroll') speech.speak(text, 1);
  };

  const run = async (): Promise<FaceCaptureDone | null> => {
    if (!liveCameraSupported()) {
      onUnavailable();
      return null;
    }
    setError(null);
    speech.prime();
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
    } catch {
      setError('打不开摄像头：请允许这个网页用摄像头');
      onUnavailable();
      return null;
    }
    setPhase('running');
    try {
      const v = video.current!;
      v.srcObject = stream.current;
      await v.play();
      const challenge = await api.post<FaceChallenge>('/api/oa/face/challenge', { purpose });
      const frames: FaceChallengeFrame[] = [];
      say('请正对镜头');
      await wait(purpose === 'enroll' ? 1800 : 900);
      frames.push({ step: 'start', data: grab(v) });
      for (const [i, action] of challenge.actions.entries()) {
        say(`请${LIVENESS_ACTION_PROMPTS[action]}`);
        await wait(LIVENESS_CAPTURE.leadMs + 600);
        for (let k = 0; k < LIVENESS_CAPTURE.framesPerAction; k++) {
          frames.push({ step: i, data: grab(v) });
          await wait(LIVENESS_CAPTURE.intervalMs);
        }
      }
      if (purpose === 'enroll') {
        say('请再正对镜头');
        await wait(1500);
      } else {
        await wait(500);
      }
      frames.push({ step: 'end', data: grab(v) });
      stop();
      setPhase('checking');
      setPrompt('');
      // 判定按结果幂等：同一个挑战再交返回原来的结果；这里没收到就重新拍一次（新挑战）
      const result = await api.post<FaceChallengeResult>(`/api/oa/face/challenge/${challenge.id}/frames`, { frames }, { timeoutMs: 30_000 });
      if (purpose === 'enroll') speech.speak(result.blocked ? '没录好，请再来一次' : '录好了', 1);
      if (result.blocked) setError(result.message);
      return { challengeId: challenge.id, result };
    } catch (e) {
      setError(`没拍完：${errorMessage(e)}；请重来`);
      return null;
    } finally {
      stop();
      setPhase('idle');
      setPrompt('');
    }
  };
  return { video, phase, prompt, error, run };
}

function CameraView({ video, phase, prompt, tall }: { video: React.RefObject<HTMLVideoElement | null>; phase: string; prompt: string; tall?: boolean }) {
  return (
    <div className={phase === 'running' ? 'relative mx-auto w-full max-w-xs overflow-hidden rounded-lg bg-ink' : 'hidden'}>
      <video ref={video} playsInline muted className={`w-full -scale-x-100 object-cover ${tall ? 'aspect-[3/4]' : 'aspect-square'}`} aria-label="摄像头画面" />
      {prompt && (
        <p className="absolute inset-x-0 bottom-0 bg-ink/70 py-2 text-center text-[15px] font-semibold text-paper" aria-live="assertive" data-testid="face-capture-prompt">
          {prompt}
        </p>
      )}
    </div>
  );
}

/** 刷脸打卡：正对镜头约 1 秒 */
export function FacePunchCapture({
  done,
  onDone,
  onUnavailable,
  disabled,
}: {
  done: FaceCaptureDone | null;
  onDone: (d: FaceCaptureDone | null) => void;
  onUnavailable: () => void;
  disabled?: boolean;
}) {
  const cap = useFaceCapture('punch', onUnavailable);
  const ok = done && !done.result.blocked;
  return (
    <div className="mt-3 space-y-2" data-testid="punch-face-live">
      <CameraView video={cap.video} phase={cap.phase} prompt={cap.prompt} />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          icon={<ScanFace className="size-4" />}
          loading={cap.phase !== 'idle'}
          disabled={disabled || cap.phase !== 'idle'}
          onClick={() => {
            onDone(null);
            void cap.run().then((d) => d && onDone(d));
          }}
          data-testid="punch-face-start"
        >
          {done ? '重新刷脸' : '刷脸'}
        </Button>
        <span className="text-[13px] text-ink-3" data-testid="punch-face-result">
          {cap.phase === 'checking' ? '正在核对…' : done ? done.result.message : '这个考勤组要人脸：点「刷脸」，正对镜头一秒'}
        </span>
      </div>
      {cap.error && !ok && (
        <Notice tone="warning" data-testid="punch-face-error">
          {cap.error}
        </Notice>
      )}
    </div>
  );
}

/** 动态录入：语音提示正对、左右转头，录好以后外面拿 challengeId 提交录入 */
export function FaceEnrollCapture({
  done,
  onDone,
  onUnavailable,
  disabled,
}: {
  done: FaceCaptureDone | null;
  onDone: (d: FaceCaptureDone | null) => void;
  onUnavailable: () => void;
  disabled?: boolean;
}) {
  const cap = useFaceCapture('enroll', onUnavailable);
  const ok = done && !done.result.blocked;
  return (
    <div className="space-y-3" data-testid="face-enroll-capture">
      <CameraView video={cap.video} phase={cap.phase} prompt={cap.prompt} tall />
      {cap.phase === 'idle' && <p className="text-[13px] text-ink-3">光线充足、不戴帽子口罩，把手机举到脸前。点「开始录入」后照着语音提示：先正对镜头，再慢慢向左、向右转头，整个过程约 8 秒。</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant={ok ? 'secondary' : 'primary'}
          icon={<ScanFace className="size-4" />}
          loading={cap.phase !== 'idle'}
          disabled={disabled || cap.phase !== 'idle'}
          onClick={() => {
            onDone(null);
            void cap.run().then((d) => d && onDone(d));
          }}
          data-testid="face-enroll-start"
        >
          {done ? '重新录入' : '开始录入'}
        </Button>
        {cap.phase === 'checking' && <span className="text-[13px] text-ink-3">正在核对…</span>}
        {done && cap.phase === 'idle' && (
          <span className={`text-[13px] ${ok ? 'text-pine' : 'text-clay'}`} data-testid="face-enroll-result">
            {done.result.message}
          </span>
        )}
      </div>
      {cap.error && !ok && (
        <Notice tone="warning" data-testid="face-enroll-error">
          {cap.error}
        </Notice>
      )}
    </div>
  );
}
