/**
 * 整份文件的内容指纹（16 位十六进制）：两个独立的 32 位乘法散列一起算，按 3 MB 一段读。
 * 内网 HTTP 下浏览器算不了 SHA-256；这个不防人故意造碰撞，只防选错了同名、同大小但内容改过的文件。
 */
export async function fileFingerprint(file: Blob, chunkBytes = 3 * 1024 * 1024): Promise<string> {
  let h1 = 0x811c9dc5 ^ file.size;
  let h2 = 0x9747b28c ^ Math.floor(file.size / 0x100000000);
  for (let off = 0; off < file.size; off += chunkBytes) {
    const bytes = new Uint8Array(await file.slice(off, off + chunkBytes).arrayBuffer());
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      h1 = Math.imul(h1 ^ b, 0x01000193);
      h2 = Math.imul(h2 ^ b, 0x5bd1e995);
      h2 ^= h2 >>> 15;
    }
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return hex(h1) + hex(h2);
}
