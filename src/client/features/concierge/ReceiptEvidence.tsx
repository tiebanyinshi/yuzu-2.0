import { useEffect, useState } from 'react';
import { ArrowUpRight, Camera, ChevronLeft, ChevronRight, CircleHelp, Eye } from 'lucide-react';

export function EvidenceImages({ ids, title = '原始凭证', compact = false }: { ids: string[]; title?: string; compact?: boolean }) {
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState(false);
  const [rotate, setRotate] = useState(0);
  const [failed, setFailed] = useState(false);
  const current = Math.min(page, Math.max(0, ids.length - 1));
  useEffect(() => setFailed(false), [current, ids.join(',')]);
  return (
    <section className={`receipt-image-pane ${compact ? 'evidence-compact' : ''}`}>
      <div className="receipt-image-header">
        <strong>{title}</strong>
        <span>{ids.length ? `${current + 1} / ${ids.length}张` : '尚无附图'}</span>
      </div>
      {ids.length ? (
        <>
          <div className={`receipt-original ${zoom ? 'zoomed' : ''}`}>
            {failed ? (
              <div className="image-load-failed">
                <CircleHelp size={25} />
                <p>图片暂时无法显示</p>
                <a href={`/api/concierge/uploads/${ids[current]}`} target="_blank" rel="noreferrer">
                  打开凭证检查
                  <ArrowUpRight size={13} />
                </a>
              </div>
            ) : (
              <img key={ids[current]} src={`/api/concierge/uploads/${ids[current]}`} style={{ transform: `rotate(${rotate}deg)` }} alt={`${title}第${current + 1}页`} onError={() => setFailed(true)} />
            )}
          </div>
          <div className="receipt-image-tools">
            <button
              type="button"
              className="icon-btn"
              disabled={current === 0}
              aria-label="上一张凭证"
              onClick={() => {
                setPage((n) => n - 1);
                setRotate(0);
              }}
            >
              <ChevronLeft size={18} />
            </button>
            <button type="button" className="text-btn" onClick={() => setZoom((v) => !v)}>
              <Eye size={14} />
              {zoom ? '适应宽度' : '放大查看'}
            </button>
            <button type="button" className="text-btn" onClick={() => setRotate((n) => (n + 90) % 360)}>
              旋转
            </button>
            <a className="text-btn" href={`/api/concierge/uploads/${ids[current]}`} target="_blank" rel="noreferrer">
              打开原图
              <ArrowUpRight size={13} />
            </a>
            <button
              type="button"
              className="icon-btn"
              disabled={current >= ids.length - 1}
              aria-label="下一张凭证"
              onClick={() => {
                setPage((n) => n + 1);
                setRotate(0);
              }}
            >
              <ChevronRight size={18} />
            </button>
          </div>
          {ids.length > 1 && (
            <div className="evidence-thumbnails">
              {ids.map((id, i) => (
                <button
                  type="button"
                  key={id}
                  className={i === current ? 'selected' : ''}
                  onClick={() => {
                    setPage(i);
                    setRotate(0);
                  }}
                  aria-label={`查看第${i + 1}张凭证`}
                >
                  <img src={`/api/concierge/uploads/${id}`} alt={`凭证缩略图${i + 1}`} />
                  <span>{i + 1}</span>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="no-receipt-image">
          <Camera size={32} />
          <p>此记录尚未附图，不能据此推断已核验消费。</p>
        </div>
      )}
    </section>
  );
}

export async function prepareEvidence(files: File[]): Promise<File[]> {
  const result: File[] = [];
  for (const f of files) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type)) throw new Error('支持JPEG、PNG、WebP；HEIC请转换后选择。');
    if (f.size <= 4 * 1024 * 1024) {
      result.push(f);
      continue;
    }
    const url = URL.createObjectURL(f);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const scale = Math.min(1, 2400 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('浏览器无法处理图片，请改用较小JPEG。');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      if (!blob || blob.size > 4 * 1024 * 1024) throw new Error('单张图片仍超过4MB，请分段拍摄。');
      result.push(
        new File([blob], `${f.name.replace(/\.[^.]+$/, '')}.jpg`, {
          type: 'image/jpeg',
        }),
      );
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (result.reduce((n, f) => n + f.size, 0) > 12 * 1024 * 1024) throw new Error('每次上传总量不能超过12MB。');
  return result;
}
