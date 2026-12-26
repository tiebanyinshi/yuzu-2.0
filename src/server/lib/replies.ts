// 接口回包的几种固定样子：新建的 201、同一操作编号重提的 200、下载 Excel。
import type { FastifyReply } from 'fastify';
import { attachment } from './csv';

/** 新建成了：回 201 */
export function replyCreated<T>(reply: FastifyReply, body: T): T {
  reply.code(201);
  return body;
}

/** 带操作编号的新建：新建的回 201；同一编号重提、拿回原来那一次的回 200 */
export function replyOnce<T extends { replayed: boolean }>(reply: FastifyReply, result: T): T {
  reply.code(result.replayed ? 200 : 201);
  return result;
}

/** 下载 Excel（.xlsx） */
export const replyXlsx = (reply: FastifyReply, fileName: string, content: Buffer) => attachment(reply, fileName, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(content);
