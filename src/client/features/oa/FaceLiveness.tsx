// 人脸 2.0（8.3.81，docs/FACE_V2.md 第 4 节）：打卡前刷脸——打开前置摄像头的实时画面，按服务端随机给的动作（向左 / 向右转头）提示，
// 每一步抓几帧交给服务端判定（活体 + 与本人录入比对）；页面只做引导，不在浏览器里判断。
// 画面预览镜像显示（像照镜子，「向左」就是本人的左边）；交上去的帧不镜像（服务端按不镜像的画面判方向）。
// 摄像头打不开（http、没给权限、没有摄像头）时交给外面改用拍一张自拍（onUnavailable）。

import { useEffect, useRef, useState } from 'react';
import { ScanFace } from 'lucide-react';
import { LIVENESS_ACTION_PROMPTS, LIVENESS_CAPTURE, type FaceChallenge, type FaceChallengeFrame, type FaceChallengeResult } from '@shared/oa-face';
import { api, errorMessage } from '../../lib/api';
import { Button, Notice } from '../../components/ui';

export type FaceLivenessDone = { challengeId: string; result: FaceChallengeResult };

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

export function FaceLiveness({
  done,
  onDone,
  onUnavailable,
  disabled,
}: {
  done: FaceLivenessDone | null;
  onDone: (d: FaceLivenessDone | null) => void;
  onUnavailable: () => void;
  disabled?: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [phase, setPhase] = useState<'idle' | 'running' | 'checking'>('idle');
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const stop = () => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };
  useEffect(() => stop, []);

  const run = async () => {
    if (!liveCameraSupported()) {
      onUnavailable();
      return;
    }
    setError(null);
    onDone(null);
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
    } catch {
      setError('打不开摄像头：请允许这个网页用摄像头；不行的话改用拍一张自拍');
      onUnavailable();
      return;
    }
    setPhase('running');
    try {
      const v = video.current!;
      v.srcObject = stream.current;
      await v.play();
      const challenge = await api.post<FaceChallenge>('/api/oa/face/challenge', {});
      const frames: FaceChallengeFrame[] = [];
      setPrompt('请正对镜头');
      await wait(1000);
      frames.push({ step: 'start', data: grab(v) });
      for (const [i, action] of challenge.actions.entries()) {
        setPrompt(LIVENESS_ACTION_PROMPTS[action]);
        await wait(LIVENESS_CAPTURE.leadMs);
        for (let k = 0; k < LIVENESS_CAPTURE.framesPerAction; k++) {
          frames.push({ step: i, data: grab(v) });
          await wait(LIVENESS_CAPTURE.intervalMs);
        }
      }
      setPrompt('请再正对镜头');
      await wait(900);
      frames.push({ step: 'end', data: grab(v) });
      stop();
      setPhase('checking');
      setPrompt('');
      // 判定按结果幂等：同一个挑战再交返回原来的结果；这里没收到就重新刷一次（新挑战）
      const result = await api.post<FaceChallengeResult>(`/api/oa/face/challenge/${challenge.id}/frames`, { frames }, { timeoutMs: 30_000 });
      onDone({ challengeId: challenge.id, result });
      if (result.blocked) setError(result.message);
    } catch (e) {
      setError(`刷脸没做完：${errorMessage(e)}；请重新刷脸`);
    } finally {
      stop();
      setPhase('idle');
      setPrompt('');
    }
  };

  const ok = done && !done.result.blocked;
  return (
    <div className="mt-3 space-y-2" data-testid="punch-face-live">
      <div className={phase === 'running' ? 'relative mx-auto w-full max-w-xs overflow-hidden rounded-lg bg-ink' : 'hidden'}>
        <video ref={video} playsInline muted className="aspect-[3/4] w-full -scale-x-100 object-cover" aria-label="摄像头画面" />
        {prompt && (
          <p className="absolute inset-x-0 bottom-0 bg-ink/70 py-2 text-center text-[15px] font-semibold text-paper" aria-live="assertive" data-testid="punch-face-prompt">
            {prompt}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" icon={<ScanFace className="size-4" />} loading={phase !== 'idle'} disabled={disabled || phase !== 'idle'} onClick={() => void run()} data-testid="punch-face-start">
          {done ? '重新刷脸' : '刷脸'}
        </Button>
        <span className="text-[13px] text-ink-3" data-testid="punch-face-result">
          {phase === 'checking' ? '正在核对…' : done ? done.result.message : '这个考勤组要人脸：点「刷脸」，按提示慢慢转头'}
        </span>
      </div>
      {error && !ok && (
        <Notice tone="warning" data-testid="punch-face-error">
          {error}
        </Notice>
      )}
    </div>
  );
}
