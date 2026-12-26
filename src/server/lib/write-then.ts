import type { FastifyRequest } from 'fastify';
import { ctxOf, type Deps, type OpContext } from './context';
import { idParam, parse } from './validate';

/**
 * 写接口的处理函数：做完这件事，回最新的一页（看板、后台清单）。run 是「依赖、（路径里的编号、）请求体、操作上下文」这样的业务函数：
 * `const then = writeThen(deps, () => spaceLedger(sql))`，登记时 `app.post(路径, { preHandler }, then.body(createSpace))`；路径带 :id 的用 then.byId
 */
export function writeThen<V>(deps: Deps, view: (req: FastifyRequest) => Promise<V>) {
  const done = async (req: FastifyRequest, work: Promise<unknown>) => {
    await work;
    return view(req);
  };
  return {
    /** 新建与修改同一个业务函数的（saveRoom(deps, null, …)）：新建走这个，修改走 byId */
    create: (run: (deps: Deps, id: null, raw: unknown, ctx: OpContext) => Promise<unknown>) => async (req: FastifyRequest) => done(req, run(deps, null, req.body, ctxOf(req))),
    body: (run: (deps: Deps, raw: unknown, ctx: OpContext) => Promise<unknown>) => async (req: FastifyRequest) => done(req, run(deps, req.body, ctxOf(req))),
    byId: (run: (deps: Deps, id: number, raw: unknown, ctx: OpContext) => Promise<unknown>) => async (req: FastifyRequest) => done(req, run(deps, parse(idParam, req.params).id, req.body, ctxOf(req))),
  };
}
