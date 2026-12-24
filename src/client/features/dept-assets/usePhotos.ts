import { useEffect, useRef, useState } from 'react';
import type { ImageRef } from '@shared/requests';
import { api } from '../../lib/api';
import { imagePayload } from '../../components/Images';

/**
 * 位置照片、报损照片（docs/DEPT_ASSETS.md 第 4 节）：上传后服务端只回照片的摘要，提交时带摘要。
 * 给公共的 ImagePicker 用：页面上显示本机这张图，id 只是本页的序号
 */
export function usePhotos() {
  const [value, setValue] = useState<ImageRef[]>([]);
  const sha = useRef(new Map<number, string>());
  const next = useRef(1);
  useEffect(() => {
    const all = sha.current;
    return () => all.clear();
  }, []);
  const upload = async (file: File): Promise<ImageRef> => {
    const body = await imagePayload(file);
    const { photo } = await api.post<{ photo: string }>('/api/erp/dept-stock/places/photos', body, { timeoutMs: 30_000 });
    const id = next.current++;
    sha.current.set(id, photo);
    return { id, url: `data:${body.mime};base64,${body.data}` };
  };
  return {
    value,
    setValue,
    upload,
    /** 提交时带的摘要 */
    photos: value.map((v) => sha.current.get(v.id)!).filter(Boolean),
  };
}
