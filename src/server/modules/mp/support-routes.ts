// 小程序端口的在线客服接口（方案 B 全自研闭环，/api/mp/support/*）：
// 仅需网关验证过的 openid（未绑定游客与已绑定会员均可直接咨询和转人工）。

import type { FastifyInstance } from 'fastify';
import type { Deps } from '../../lib/context';
import { idParam, parse } from '../../lib/validate';
import { openidOf } from './member';
import { requireMpEnabled } from './rules';
import {
  cancelSupportQueue,
  closeMemberSupportSession,
  createSupportTicket,
  feedbackSupportMessage,
  getSupportSession,
  getSupportUnread,
  listMemberContextCards,
  listMemberSupportTickets,
  rateSupportSession,
  requestHumanSupport,
  sendMemberSupportMessage,
} from './support';

export function registerMpSupportRoutes(app: FastifyInstance, deps: Deps) {
  const enabled = requireMpEnabled(deps.sql);

  app.get('/api/mp/support/unread', { preHandler: enabled }, async (req) => getSupportUnread(deps, openidOf(req)));
  app.get('/api/mp/support/session', { preHandler: enabled }, async (req) => getSupportSession(deps, openidOf(req)));
  app.post('/api/mp/support/messages', { preHandler: enabled }, async (req, reply) => {
    const res = await sendMemberSupportMessage(deps, openidOf(req), req.body);
    reply.code(res.replayed ? 200 : 201);
    return res;
  });
  app.post('/api/mp/support/messages/:id/feedback', { preHandler: enabled }, async (req) =>
    feedbackSupportMessage(deps, openidOf(req), parse(idParam, req.params).id, req.body),
  );
  app.post('/api/mp/support/transfer', { preHandler: enabled }, async (req) => requestHumanSupport(deps, openidOf(req), req.body));
  app.post('/api/mp/support/transfer/cancel', { preHandler: enabled }, async (req) => cancelSupportQueue(deps, openidOf(req)));
  app.post('/api/mp/support/close', { preHandler: enabled }, async (req) => closeMemberSupportSession(deps, openidOf(req)));
  app.post('/api/mp/support/rate', { preHandler: enabled }, async (req) => rateSupportSession(deps, openidOf(req), req.body));
  app.get('/api/mp/support/tickets', { preHandler: enabled }, async (req) => listMemberSupportTickets(deps, openidOf(req)));
  app.post('/api/mp/support/tickets', { preHandler: enabled }, async (req, reply) => {
    const res = await createSupportTicket(deps, openidOf(req), req.body);
    reply.code(res.replayed ? 200 : 201);
    return res;
  });
  app.get('/api/mp/support/context-cards', { preHandler: enabled }, async (req) => listMemberContextCards(deps, openidOf(req)));
}
