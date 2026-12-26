import type { FastifyReply } from 'fastify';
import { attachment } from './csv';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Excel 下载：设好响应头，原样返回文件内容（CSV 用 lib/csv 的 csvReply） */
export function xlsxReply(reply: FastifyReply, fileName: string, file: Buffer): Buffer {
  attachment(reply, fileName, XLSX_TYPE);
  return file;
}
