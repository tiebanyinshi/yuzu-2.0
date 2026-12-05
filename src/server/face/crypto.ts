// 人脸 2.0（docs/FACE_V2.md 第 5 节）：人脸特征的加密（同工资表原件的做法，AES-256-GCM）。密钥 FACE_DATA_KEY 只在服务器 .env。

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { AppConfig } from '../config';

/** 模拟模式（开发、测试的用例）没配密钥时用的固定密钥（不是秘密）；不模拟的环境一律要配 FACE_DATA_KEY 才算特征 */
const MOCK_KEY = 'yuzu-mock-face-data-key-not-a-secret';
export interface FaceKey {
  key: Buffer;
  id: string;
}
/**
 * 当前密钥：配了用配的；模拟模式没配用固定的模拟密钥；其余没配为空（不起模型、不算特征，刷脸记待人工核对）。
 * 开发环境（含 CI 的浏览器用例）不配就不起模型：照片里不是真脸，量出来都不合格
 */
export function faceKeyOf(config: Pick<AppConfig, 'faceDataKey' | 'integrations'>): FaceKey | null {
  const raw = config.faceDataKey ?? (config.integrations.mock ? MOCK_KEY : null);
  if (!raw) return null;
  return { key: createHash('sha256').update(`yuzu-face-data:${raw}`).digest(), id: createHash('sha256').update(`yuzu-face-key-id:${raw}`).digest('hex').slice(0, 16) };
}

export function encryptFeature(k: FaceKey, feature: number[]) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', k.key, iv);
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(new Float32Array(feature).buffer)), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ciphertext, keyId: k.id };
}

export function decryptFeature(k: FaceKey, f: { iv: Buffer; tag: Buffer; ciphertext: Buffer }): number[] {
  const decipher = createDecipheriv('aes-256-gcm', k.key, f.iv);
  decipher.setAuthTag(f.tag);
  const plain = Buffer.concat([decipher.update(f.ciphertext), decipher.final()]);
  return Array.from(new Float32Array(plain.buffer, plain.byteOffset, plain.byteLength / 4));
}
