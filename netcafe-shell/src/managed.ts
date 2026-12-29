import { createConnection } from 'node:net';
import { Refused, type Host } from './station';

const channel = '\\\\.\\pipe\\TangqiSeatGuard.v1';

export function libraryReply<T>(line: string): T {
  const { status, data } = JSON.parse(line);
  if ([400, 401, 403, 404, 409, 422].includes(status)) throw new Refused();
  if (status !== 200 || data == null) throw new Error('机位服务暂不可用');
  return data;
}

// 无网络监听。仅在本机请求指定服务，由服务核对 Windows 登录会话与本次使用单。
export const managedPost: Host['post'] = <T>(path: string, body: object) =>
  new Promise<T>((resolve, reject) => {
    const socket = createConnection(channel);
    const fail = () => {
      socket.destroy();
      reject(new Error('无法连接机位服务'));
    };
    let line = '';
    socket.setTimeout(6000, fail);
    socket.setEncoding('utf8');
    socket.once('error', fail);
    socket.once('end', fail);
    socket.once('connect', () => socket.write(JSON.stringify({ path, body }) + '\n'));
    socket.on('data', (chunk) => {
      line += chunk;
      if (line.length > 9 * 1024 * 1024) return fail();
      if (!line.includes('\n')) return;
      socket.destroy();
      try {
        resolve(libraryReply<T>(line));
      } catch (error) {
        reject(error);
      }
    });
  });
