// 附件、备份用例共用的合成文件：内容由种子定，同一个种子每次一样。不连数据库。

import { createHash } from 'node:crypto';

export const sha256Hex = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** n 个字节的合成 PDF：开头像 PDF，后面是种子推出来的字节 */
export function syntheticPdf(n: number, seed: number): Buffer {
  const b = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x >>> 24;
  }
  b.write('%PDF-1.4\n', 0, 'latin1');
  return b;
}

/** MP4 里的一个盒子：4 字节长度 + 4 字节类型 + 内容 */
export function mp4Box(type: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + payload.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, payload]);
}
