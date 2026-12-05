// 标准 age v1（age-encryption.org/v1）X25519 流式加解密（零第三方依赖，复用 Node.js 内置 node:crypto）。
//   · 与官方 FiloSottile/age CLI 字节级互通：用 age -r age1... 加密的文件这里能解，这里加密的文件也能直接用 age -d -i key.txt 解开；
//   · 严格复用门店既有 age 公私钥体系（AGE_RECIPIENT=age1... 放公钥用于上传，AGE-SECRET-KEY-1... 私钥离线保管仅恢复时使用）；
//   · STREAM 64 KiB 分块流式处理：加密/解密 200 MB 培训视频也只占常数内存；
//   · 严格遵循 C2SP age 规范：Bech32（const=1）、RFC 7748 拒全零共享密钥、无填充规范 Base64、Header HMAC-SHA256 恒定时间比对、
//     防截断（必须见到 final flag 0x01）、防尾部拼接、非首块拒绝空明文末块。

import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, unlink, type FileHandle } from 'node:fs/promises';
import type { Readable } from 'node:stream';

const AGE_VERSION_LINE = 'age-encryption.org/v1';
const X25519_INFO = Buffer.from('age-encryption.org/v1/X25519', 'ascii');
const HEADER_INFO = Buffer.from('header', 'ascii');
const PAYLOAD_INFO = Buffer.from('payload', 'ascii');
const ZERO_NONCE = Buffer.alloc(12);
const CHUNK_SIZE = 64 * 1024;
const TAG_SIZE = 16;
const ENC_CHUNK_SIZE = CHUNK_SIZE + TAG_SIZE;
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_STANZA_BODY_LINE = 64;

// X25519 DER 固定前缀（RFC 8410）
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

// ───────────────────────── Bech32（BIP-173，age v1 使用 const = 1）─────────────────────────

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3] as const;

function bech32Polymod(values: readonly number[]): number {
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((b >>> i) & 1) chk ^= BECH32_GEN[i]!;
    }
  }
  return chk >>> 0;
}

function bech32HrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function convertBits(data: readonly number[] | Uint8Array, fromBits: number, toBits: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const maxv = (1 << toBits) - 1;
  const out: number[] = [];
  for (const value of data) {
    if (value < 0 || value >>> fromBits !== 0) throw new Error('Bech32 数据位超出范围');
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      out.push((acc >>> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (toBits - bits)) & maxv);
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    throw new Error('Bech32 尾部填充位无效');
  }
  return out;
}

function bech32Encode(hrp: string, bytes: Uint8Array, uppercase = false): string {
  const data = convertBits(bytes, 8, 5, true);
  const polymod = bech32Polymod([...bech32HrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum: number[] = [];
  for (let i = 0; i < 6; i++) checksum.push((polymod >>> (5 * (5 - i))) & 31);
  let out = `${hrp}1`;
  for (const d of [...data, ...checksum]) out += BECH32_CHARSET[d]!;
  return uppercase ? out.toUpperCase() : out;
}

function bech32Decode(str: string, expectedHrp: string, requireCase: 'lower' | 'upper-or-lower'): Buffer {
  if (!str || str.length > 90) throw new Error('age 密钥长度无效');
  let hasLower = false;
  let hasUpper = false;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 33 || c > 126) throw new Error('age 密钥包含非法字符');
    if (c >= 97 && c <= 122) hasLower = true;
    if (c >= 65 && c <= 90) hasUpper = true;
  }
  if (hasLower && hasUpper) throw new Error('age 密钥不允许大小写混写');
  if (requireCase === 'lower' && hasUpper) throw new Error('age 公钥必须全部小写');
  const lower = str.toLowerCase();
  const sep = lower.lastIndexOf('1');
  if (sep < 1 || sep + 7 > lower.length) throw new Error('age 密钥缺少有效的 Bech32 分隔符');
  const hrp = lower.slice(0, sep);
  if (hrp !== expectedHrp) throw new Error(`age 密钥前缀应为 ${expectedHrp}1`);
  const data: number[] = [];
  for (let i = sep + 1; i < lower.length; i++) {
    const idx = BECH32_CHARSET.indexOf(lower[i]!);
    if (idx < 0) throw new Error('age 密钥包含非法 Bech32 字符');
    data.push(idx);
  }
  if (bech32Polymod([...bech32HrpExpand(hrp), ...data]) !== 1) throw new Error('age 密钥校验和不对（请检查是否复制完整）');
  return Buffer.from(convertBits(data.slice(0, -6), 5, 8, false));
}

// ───────────────────────── 严格无填充 Base64（C2SP age 规范）─────────────────────────

const B64_NOPAD_RE = /^[A-Za-z0-9+/]*$/;

function b64EncodeNoPad(buf: Uint8Array): string {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '');
}

function b64DecodeNoPad(str: string): Buffer {
  if (!B64_NOPAD_RE.test(str) || str.length % 4 === 1) throw new Error('age 头部的 Base64 编码格式无效');
  const buf = Buffer.from(str, 'base64');
  // 严格校验规范编码（拒绝非零 trailing bits）
  if (b64EncodeNoPad(buf) !== str) throw new Error('age 头部存在非规范 Base64 尾位');
  return buf;
}

// ───────────────────────── 密钥解析、生成与校验 ─────────────────────────

export interface AgeRecipient {
  readonly encoded: string;
  readonly publicKey: Buffer;
}

export interface AgeIdentity {
  readonly encoded: string;
  readonly privateKey: Buffer;
  readonly publicKey: Buffer;
  readonly recipient: string;
}

function x25519PublicFromPrivate(rawPriv: Buffer): Buffer {
  const privKey = createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, rawPriv]), format: 'der', type: 'pkcs8' });
  const spki = createPublicKey(privKey).export({ format: 'der', type: 'spki' });
  return Buffer.from(spki.subarray(spki.length - 32));
}

function x25519SharedSecret(rawPriv: Buffer, rawPub: Buffer): Buffer {
  const privKey = createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, rawPriv]), format: 'der', type: 'pkcs8' });
  const pubKey = createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, rawPub]), format: 'der', type: 'spki' });
  let shared: Buffer;
  try {
    shared = diffieHellman({ privateKey: privKey, publicKey: pubKey });
  } catch {
    throw new Error('X25519 密钥协商失败（无效公钥点）');
  }
  if (shared.length !== 32 || shared.every((b) => b === 0)) {
    throw new Error('X25519 共享密钥为全零（拒绝低阶点）');
  }
  return shared;
}

/** 生成一对标准 age X25519 密钥（测试与演练用） */
export function generateAgeKeyPair(): { identity: string; recipient: string } {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const rawPriv = Buffer.from(pkcs8.subarray(pkcs8.length - 32));
  const rawPub = Buffer.from(spki.subarray(spki.length - 32));
  return {
    identity: bech32Encode('age-secret-key-', rawPriv, true),
    recipient: bech32Encode('age', rawPub, false),
  };
}

/** 解析单个 age 公钥（显式拒绝私钥误填入 AGE_RECIPIENT） */
export function parseAgeRecipient(raw: string): AgeRecipient {
  const s = raw.trim();
  if (/^age-secret-key-/i.test(s)) {
    throw new Error('AGE_RECIPIENT 必须是公钥（age1 开头），严禁把私钥（AGE-SECRET-KEY-）写入线上配置');
  }
  const publicKey = bech32Decode(s, 'age', 'lower');
  if (publicKey.length !== 32) throw new Error('age 公钥解码长度必须是 32 字节');
  // 提前检查非全零公钥
  if (publicKey.every((b) => b === 0)) throw new Error('age 公钥无效（全零点）');
  return { encoded: s, publicKey };
}

/** 解析单个或多个逗号/换行分隔的 age 公钥（支持多公钥同时加密便于密钥轮换） */
export function parseAgeRecipients(raw: string): AgeRecipient[] {
  const parts = raw
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
  if (parts.length === 0) throw new Error('缺少 age 公钥（AGE_RECIPIENT，应以 age1 开头）');
  const seen = new Set<string>();
  const out: AgeRecipient[] = [];
  for (const p of parts) {
    const r = parseAgeRecipient(p);
    if (!seen.has(r.encoded)) {
      seen.add(r.encoded);
      out.push(r);
    }
  }
  return out;
}

/** 解析单个 age 私钥（AGE-SECRET-KEY-1...） */
export function parseAgeIdentity(raw: string): AgeIdentity {
  const s = raw.trim();
  const privateKey = bech32Decode(s, 'age-secret-key-', 'upper-or-lower');
  if (privateKey.length !== 32) throw new Error('age 私钥解码长度必须是 32 字节');
  const publicKey = x25519PublicFromPrivate(privateKey);
  return {
    encoded: s.toUpperCase(),
    privateKey,
    publicKey,
    recipient: bech32Encode('age', publicKey, false),
  };
}

/** 解析标准 age-keygen 密钥文件内容（跳过空行与 # 注释行，支持多把私钥轮换解密） */
export function parseAgeIdentities(content: string): AgeIdentity[] {
  const out: AgeIdentity[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    out.push(parseAgeIdentity(line));
  }
  if (out.length === 0) throw new Error('密钥文件中没有找到有效的 age 私钥（AGE-SECRET-KEY-1...）');
  return out;
}

// ───────────────────────── Header 构造与解析 ─────────────────────────

function hkdf32(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array): Buffer {
  return Buffer.from(hkdfSync('sha256', ikm, salt, info, 32));
}

function buildHeader(fileKey: Buffer, recipients: readonly AgeRecipient[]): Buffer {
  const lines: string[] = [AGE_VERSION_LINE];
  for (const r of recipients) {
    const { privateKey, publicKey } = generateKeyPairSync('x25519');
    const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
    const spki = publicKey.export({ format: 'der', type: 'spki' });
    const esk = Buffer.from(pkcs8.subarray(pkcs8.length - 32));
    const epk = Buffer.from(spki.subarray(spki.length - 32));
    const shared = x25519SharedSecret(esk, r.publicKey);
    const wrapKey = hkdf32(shared, Buffer.concat([epk, r.publicKey]), X25519_INFO);
    const cipher = createCipheriv('chacha20-poly1305', wrapKey, ZERO_NONCE, { authTagLength: TAG_SIZE });
    const wrapped = Buffer.concat([cipher.update(fileKey), cipher.final(), cipher.getAuthTag()]);
    lines.push(`-> X25519 ${b64EncodeNoPad(epk)}`);
    lines.push(b64EncodeNoPad(wrapped));
  }
  lines.push('---');
  const macInput = Buffer.from(lines.join('\n'), 'ascii');
  const hmacKey = hkdf32(fileKey, Buffer.alloc(0), HEADER_INFO);
  const mac = createHmac('sha256', hmacKey).update(macInput).digest();
  return Buffer.concat([macInput, Buffer.from(` ${b64EncodeNoPad(mac)}\n`, 'ascii')]);
}

interface ParsedStanza {
  args: string[];
  body: Buffer;
}

function isVChar(s: string): boolean {
  if (!s.length) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x21 || c > 0x7e) return false;
  }
  return true;
}

function parseHeader(headerBytes: Buffer): { stanzas: ParsedStanza[]; macInput: Buffer; mac: Buffer } {
  const text = headerBytes.toString('latin1');
  if (!text.endsWith('\n')) throw new Error('age 头部缺少换行结束符');
  const lines = text.slice(0, -1).split('\n');
  if (lines[0] !== AGE_VERSION_LINE) throw new Error('不是有效的 age v1 加密文件（头部版本不符）');
  const stanzas: ParsedStanza[] = [];
  let i = 1;
  while (i < lines.length && lines[i]!.startsWith('-> ')) {
    const args = lines[i]!.slice(3).split(' ');
    if (args.length < 1 || !args.every(isVChar)) throw new Error('age 头部 stanza 参数格式无效');
    i++;
    const bodyChunks: string[] = [];
    for (;;) {
      if (i >= lines.length) throw new Error('age 头部 stanza 意外截断');
      const bl = lines[i]!;
      if (bl.length > MAX_STANZA_BODY_LINE) throw new Error('age 头部 stanza 行超长');
      if (bl.includes('\r')) throw new Error('age 头部不允许 CRLF 换行');
      bodyChunks.push(bl);
      i++;
      if (bl.length < MAX_STANZA_BODY_LINE) break;
    }
    const body = b64DecodeNoPad(bodyChunks.join(''));
    stanzas.push({ args, body });
  }
  if (stanzas.length === 0) throw new Error('age 头部缺少 recipient stanza');
  if (i !== lines.length - 1) throw new Error('age 头部格式错误（未在预期位置遇到 ---）');
  const footer = lines[i]!;
  if (!footer.startsWith('--- ')) throw new Error('age 头部缺少 MAC 行');
  const mac = b64DecodeNoPad(footer.slice(4));
  if (mac.length !== 32) throw new Error('age 头部 MAC 长度不对');
  const macInput = Buffer.from([...lines.slice(0, i), '---'].join('\n'), 'ascii');
  return { stanzas, macInput, mac };
}

function unwrapFileKey(parsed: { stanzas: ParsedStanza[]; macInput: Buffer; mac: Buffer }, identities: readonly AgeIdentity[]): Buffer {
  for (const stanza of parsed.stanzas) {
    if (stanza.args[0] !== 'X25519') continue;
    if (stanza.args.length !== 2) throw new Error('age X25519 stanza 参数个数不对');
    const epk = b64DecodeNoPad(stanza.args[1]!);
    if (epk.length !== 32) throw new Error('age X25519 临时公钥长度不对');
    if (stanza.body.length !== 32) throw new Error('age X25519 密文密钥长度不对');
    const ct = stanza.body.subarray(0, 16);
    const tag = stanza.body.subarray(16, 32);
    for (const id of identities) {
      let shared: Buffer;
      try {
        shared = x25519SharedSecret(id.privateKey, epk);
      } catch {
        throw new Error('age X25519 stanza 包含非法低阶公钥点');
      }
      const wrapKey = hkdf32(shared, Buffer.concat([epk, id.publicKey]), X25519_INFO);
      const decipher = createDecipheriv('chacha20-poly1305', wrapKey, ZERO_NONCE, { authTagLength: TAG_SIZE });
      decipher.setAuthTag(tag);
      try {
        const fileKey = Buffer.concat([decipher.update(ct), decipher.final()]);
        if (fileKey.length !== 16) continue;
        const hmacKey = hkdf32(fileKey, Buffer.alloc(0), HEADER_INFO);
        const expectedMac = createHmac('sha256', hmacKey).update(parsed.macInput).digest();
        if (!timingSafeEqual(expectedMac, parsed.mac)) {
          throw new Error('age 头部 MAC 校验失败（密文头可能被篡改）');
        }
        return fileKey;
      } catch (error) {
        if (error instanceof Error && error.message.includes('MAC')) throw error;
        // 这一把私钥对不上这个 stanza，继续试下一把
      }
    }
  }
  throw new Error('提供的 age 私钥无法解开此密文（密钥不匹配）');
}

// ───────────────────────── STREAM 分块加解密 ─────────────────────────

function chunkNonce(counter: number, last: boolean): Buffer {
  if (!Number.isSafeInteger(counter) || counter < 0) throw new Error('age STREAM 块序号溢出');
  const nonce = Buffer.alloc(12);
  let n = BigInt(counter);
  for (let i = 10; i >= 0; i--) {
    nonce[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  nonce[11] = last ? 1 : 0;
  return nonce;
}

function encryptChunk(payloadKey: Buffer, counter: number, last: boolean, plain: Buffer): Buffer {
  const cipher = createCipheriv('chacha20-poly1305', payloadKey, chunkNonce(counter, last), { authTagLength: TAG_SIZE });
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function decryptChunk(payloadKey: Buffer, counter: number, last: boolean, enc: Buffer): Buffer {
  if (enc.length < TAG_SIZE) throw new Error('age 密文块截断');
  const ct = enc.subarray(0, enc.length - TAG_SIZE);
  const tag = enc.subarray(enc.length - TAG_SIZE);
  const decipher = createDecipheriv('chacha20-poly1305', payloadKey, chunkNonce(counter, last), { authTagLength: TAG_SIZE });
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    throw new Error('age 密文块校验失败（内容损坏或被篡改）');
  }
}

/** 内存加密（适合小文件、清单 JSON、密钥配对探针） */
export function ageEncryptBuffer(plaintext: Uint8Array, recipients: readonly AgeRecipient[]): Buffer {
  if (recipients.length === 0) throw new Error('至少需要一个 age 公钥');
  const plain = Buffer.from(plaintext);
  const fileKey = randomBytes(16);
  const header = buildHeader(fileKey, recipients);
  const streamNonce = randomBytes(16);
  const payloadKey = hkdf32(fileKey, streamNonce, PAYLOAD_INFO);
  const out: Buffer[] = [header, streamNonce];
  if (plain.length === 0) {
    out.push(encryptChunk(payloadKey, 0, true, Buffer.alloc(0)));
  } else {
    let counter = 0;
    for (let offset = 0; offset < plain.length; offset += CHUNK_SIZE) {
      const end = Math.min(offset + CHUNK_SIZE, plain.length);
      const isLast = end === plain.length;
      out.push(encryptChunk(payloadKey, counter++, isLast, plain.subarray(offset, end)));
    }
  }
  return Buffer.concat(out);
}

/** 内存解密（适合小文件、清单 JSON、官方向量校验与密钥探针） */
export function ageDecryptBuffer(ciphertext: Uint8Array, identities: readonly AgeIdentity[]): Buffer {
  if (identities.length === 0) throw new Error('至少需要一个 age 私钥');
  const buf = Buffer.from(ciphertext);
  const headerEnd = findHeaderEnd(buf);
  if (headerEnd < 0) throw new Error('age 密文缺少完整的头部结束标记');
  const parsed = parseHeader(buf.subarray(0, headerEnd));
  const fileKey = unwrapFileKey(parsed, identities);
  if (buf.length < headerEnd + 16) throw new Error('age 密文缺少 STREAM 随机数（文件截断）');
  const streamNonce = buf.subarray(headerEnd, headerEnd + 16);
  const payloadKey = hkdf32(fileKey, streamNonce, PAYLOAD_INFO);
  const payload = buf.subarray(headerEnd + 16);
  if (payload.length < TAG_SIZE) throw new Error('age 密文载荷截断');

  const out: Buffer[] = [];
  let offset = 0;
  let counter = 0;
  let sawFinal = false;
  while (offset < payload.length) {
    if (sawFinal) throw new Error('age 密文末尾存在多余字节');
    const remaining = payload.length - offset;
    const isLast = remaining <= ENC_CHUNK_SIZE;
    const slice = payload.subarray(offset, isLast ? payload.length : offset + ENC_CHUNK_SIZE);
    offset += slice.length;
    const plain = decryptChunk(payloadKey, counter, isLast, slice);
    if (isLast && counter > 0 && plain.length === 0) {
      throw new Error('age 密文存在非法的空尾块');
    }
    if (isLast) sawFinal = true;
    out.push(plain);
    counter++;
  }
  if (!sawFinal) throw new Error('age 密文缺少最终块（文件截断）');
  return Buffer.concat(out);
}

function findHeaderEnd(buf: Buffer): number {
  const limit = Math.min(buf.length, MAX_HEADER_BYTES);
  let pos = 0;
  while (pos < limit) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0 || nl >= limit) return -1;
    if (buf.subarray(pos, Math.min(pos + 4, nl)).toString('latin1') === '--- ') {
      return nl + 1;
    }
    pos = nl + 1;
  }
  throw new Error('age 密文头部超过 64 KiB 上限');
}

export interface AgeEncryptFileResult {
  plainBytes: number;
  plainSha256: string;
  cipherBytes: number;
  cipherSha256: string;
  cipherMd5Base64: string;
}

async function writeAll(fh: FileHandle, chunk: Buffer): Promise<void> {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await fh.write(chunk, offset, chunk.length - offset);
    if (bytesWritten <= 0) throw new Error('写入文件失败（写入字节数为 0）');
    offset += bytesWritten;
  }
}

/** 流式加密文件到目标路径（0o600），同步返回明文 SHA-256、密文长度、密文 SHA-256 与 Content-MD5（常数内存） */
export async function ageEncryptFile(srcPath: string, destPath: string, recipients: readonly AgeRecipient[], mode = 0o600): Promise<AgeEncryptFileResult> {
  if (recipients.length === 0) throw new Error('至少需要一个 age 公钥');
  const fileKey = randomBytes(16);
  const header = buildHeader(fileKey, recipients);
  const streamNonce = randomBytes(16);
  const payloadKey = hkdf32(fileKey, streamNonce, PAYLOAD_INFO);

  const plainHash = createHash('sha256');
  const cipherHash = createHash('sha256');
  const cipherMd5 = createHash('md5');
  let plainBytes = 0;
  let cipherBytes = 0;

  const fh = await open(destPath, 'wx', mode);
  const writeCipher = async (chunk: Buffer) => {
    await writeAll(fh, chunk);
    cipherHash.update(chunk);
    cipherMd5.update(chunk);
    cipherBytes += chunk.length;
  };
  let ok = false;
  try {
    await writeCipher(header);
    await writeCipher(streamNonce);

    // 最多保留一个待发满块：只有读到后续字节时才把上一块标为 last=false，保证恰好 64 KiB 整数倍时不产生非法空尾块
    let pending: Buffer = Buffer.alloc(0);
    let counter = 0;
    for await (const raw of createReadStream(srcPath, { highWaterMark: CHUNK_SIZE })) {
      const piece = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (piece.length === 0) continue;
      plainHash.update(piece);
      plainBytes += piece.length;
      pending = pending.length === 0 ? piece : Buffer.concat([pending, piece]);
      while (pending.length > CHUNK_SIZE) {
        await writeCipher(encryptChunk(payloadKey, counter++, false, pending.subarray(0, CHUNK_SIZE)));
        pending = pending.subarray(CHUNK_SIZE);
      }
    }
    await writeCipher(encryptChunk(payloadKey, counter, true, pending));
    await fh.sync();
    ok = true;
  } finally {
    fileKey.fill(0);
    payloadKey.fill(0);
    await fh.close();
    if (!ok) await unlink(destPath).catch(() => undefined);
  }

  return {
    plainBytes,
    plainSha256: plainHash.digest('hex'),
    cipherBytes,
    cipherSha256: cipherHash.digest('hex'),
    cipherMd5Base64: cipherMd5.digest('base64'),
  };
}

export interface AgeDecryptResult {
  plainBytes: number;
  plainSha256: string;
}

/** 流式解密 age 密文可读流，实时校验 Header MAC、每块 Poly1305 tag 并计算明文长度与 SHA-256；可选写入 destPath（传 null 仅校验不落盘） */
export async function ageDecryptStream(src: Readable, identities: readonly AgeIdentity[], destPath: string | null, opts: { expectedSize?: number; mode?: number } = {}): Promise<AgeDecryptResult> {
  if (identities.length === 0) throw new Error('至少需要一个 age 私钥');
  let buf: Buffer = Buffer.alloc(0);
  let stage: 'header' | 'nonce' | 'payload' = 'header';
  let fileKey: Buffer | null = null;
  let payloadKey: Buffer | null = null;
  let counter = 0;
  let plainBytes = 0;
  const plainHash = createHash('sha256');
  const fh = destPath ? await open(destPath, 'wx', opts.mode ?? 0o600) : null;
  let ok = false;

  const writeOut = async (chunk: Buffer) => {
    if (!fh || chunk.length === 0) return;
    await writeAll(fh, chunk);
  };

  try {
    for await (const raw of src) {
      const piece = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (piece.length === 0) continue;
      buf = buf.length === 0 ? piece : Buffer.concat([buf, piece]);

      if (stage === 'header') {
        const end = findHeaderEnd(buf);
        if (end < 0) {
          if (buf.length >= MAX_HEADER_BYTES) throw new Error('age 密文头部超过 64 KiB 上限');
          continue;
        }
        const parsed = parseHeader(buf.subarray(0, end));
        fileKey = unwrapFileKey(parsed, identities);
        buf = buf.subarray(end);
        stage = 'nonce';
      }
      if (stage === 'nonce') {
        if (buf.length < 16) continue;
        payloadKey = hkdf32(fileKey!, buf.subarray(0, 16), PAYLOAD_INFO);
        buf = buf.subarray(16);
        stage = 'payload';
      }
      if (stage === 'payload') {
        // 严格保留至少 1 字节在 buf 里，确保最后一块（即使刚好 ENC_CHUNK_SIZE）留到 EOF 按 last=true 解密
        while (buf.length > ENC_CHUNK_SIZE) {
          const plain = decryptChunk(payloadKey!, counter++, false, buf.subarray(0, ENC_CHUNK_SIZE));
          buf = buf.subarray(ENC_CHUNK_SIZE);
          plainBytes += plain.length;
          if (opts.expectedSize != null && plainBytes > opts.expectedSize) throw new Error('解密后长度超过清单记录');
          plainHash.update(plain);
          await writeOut(plain);
        }
      }
    }

    if (stage !== 'payload' || !payloadKey) throw new Error('age 密文不完整（头部或随机数截断）');
    if (buf.length < TAG_SIZE) throw new Error('age 密文缺少最终块（文件截断）');
    const lastPlain = decryptChunk(payloadKey, counter, true, buf);
    if (counter > 0 && lastPlain.length === 0) throw new Error('age 密文存在非法的空尾块');
    plainBytes += lastPlain.length;
    if (opts.expectedSize != null && plainBytes !== opts.expectedSize) {
      throw new Error(`解密后长度与清单不符（期望 ${opts.expectedSize}，实际 ${plainBytes}）`);
    }
    plainHash.update(lastPlain);
    await writeOut(lastPlain);

    if (fh) await fh.sync();
    ok = true;
    return { plainBytes, plainSha256: plainHash.digest('hex') };
  } finally {
    fileKey?.fill(0);
    payloadKey?.fill(0);
    if (fh) {
      await fh.close();
      if (!ok && destPath) await unlink(destPath).catch(() => undefined);
    }
  }
}

/** 验证公钥与私钥是否配对（在内存中加密随机探针并尝试解密比对） */
export function verifyAgeKeyPair(recipients: readonly AgeRecipient[], identities: readonly AgeIdentity[]): boolean {
  const probe = randomBytes(64);
  const cipher = ageEncryptBuffer(probe, recipients);
  try {
    const plain = ageDecryptBuffer(cipher, identities);
    return plain.equals(probe);
  } catch {
    return false;
  }
}
