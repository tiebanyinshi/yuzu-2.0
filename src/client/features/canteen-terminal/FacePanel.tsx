// 门口终端的刷脸（8.3.86，店主 2026-12-05「先扫码打卡和人脸都有」，docs/FACE_V2.md 第 11 节）：扫码名单右边一块摄像头画面，
// 员工站到前面点「刷脸」，连续抓几帧（不转头）交给门店系统认人；认不出就扫饭卡码。画面只交这一次、终端上不存。
// 摄像头要 https（或本机）才能开；打不开时这一块写明原因，扫码照旧。

import { useEffect, useRef, useState } from 'react';
import { Camera, ScanFace } from 'lucide-react';
import { CANTEEN_FACE } from '@shared/canteen-terminal';
import { cn } from '../../lib/utils';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 长边 640 的 JPEG（base64，不带前缀）；画的是摄像头原样的画面（预览才镜像） */
function grab(video: HTMLVideoElement): string {
  const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/jpeg', 0.8);
  return url.slice(url.indexOf(',') + 1);
}

type CamState = 'starting' | 'ready' | 'unsupported' | 'denied';

/** busy：上一笔还在认（按钮先灰着）；onFrames 交帧，由页面发请求、出结果 */
export function FacePanel({ busy, onFrames }: { busy: boolean; onFrames: (frames: string[]) => Promise<void> }) {
  const video = useRef<HTMLVideoElement | null>(null);
  const [cam, setCam] = useState<CamState>('starting');
  const [capturing, setCapturing] = useState(false);

  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
      setCam('unsupported');
      return;
    }
    let stream: MediaStream | null = null;
    let stopped = false;
    void navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false })
      .then(async (s) => {
        if (stopped) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          await video.current.play().catch(() => undefined);
        }
        setCam('ready');
      })
      .catch(() => setCam('denied'));
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const shoot = async () => {
    const v = video.current;
    if (!v || cam !== 'ready' || busy || capturing || !v.videoWidth) return;
    setCapturing(true);
    try {
      const frames: string[] = [];
      for (let i = 0; i < CANTEEN_FACE.frames; i++) {
        if (i) await wait(CANTEEN_FACE.intervalMs);
        frames.push(grab(v));
      }
      await onFrames(frames);
    } finally {
      setCapturing(false);
    }
  };

  const working = busy || capturing;
  return (
    <aside className="flex w-[560px] shrink-0 flex-col gap-4 rounded-3xl border border-line bg-card p-6" data-testid="terminal-face" data-cam={cam}>
      <div className="flex items-center gap-3">
        <ScanFace className="size-9 text-pine" />
        <p className="text-[28px] font-bold">刷脸核餐</p>
        <p className="ml-auto text-[18px] text-ink-3">认不出就扫饭卡码</p>
      </div>
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-ink">
        {/* 预览镜像（像照镜子）；交的帧是原样的 */}
        <video ref={video} muted playsInline className={cn('size-full -scale-x-100 object-cover', cam !== 'ready' && 'invisible')} />
        {cam !== 'ready' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center text-paper" data-testid="terminal-face-cam-note">
            <Camera className="size-14 opacity-70" />
            <p className="text-[22px] font-semibold">
              {cam === 'starting' ? '正在打开摄像头…' : cam === 'denied' ? '摄像头打不开：请检查有没有插好、浏览器有没有允许用摄像头' : '这台终端打不开摄像头（要用 https 打开门店系统）'}
            </p>
            {cam !== 'starting' && <p className="text-[18px] opacity-80">扫饭卡码照常用</p>}
          </div>
        )}
        {cam === 'ready' && <div className="pointer-events-none absolute inset-[12%_22%] rounded-[50%] border-4 border-paper/70" />}
      </div>
      <button
        type="button"
        disabled={cam !== 'ready' || working}
        onClick={() => void shoot()}
        className="tap relative h-24 rounded-2xl bg-pine text-[34px] font-black text-paper disabled:opacity-40"
        data-testid="terminal-face-shoot"
      >
        {capturing && !busy ? '请看镜头…' : busy ? '正在认…' : '刷脸'}
      </button>
      <p className="text-[18px] leading-relaxed text-ink-2">正对摄像头、摘下口罩，点「刷脸」后别动约 1 秒。只认已经在「人脸录入」里录好、同意了食堂刷脸的同事。</p>
    </aside>
  );
}
