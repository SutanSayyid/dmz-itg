import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Role } from './session';

/** Uniform error body (DESIGN 5): no stack traces or internals. */
export function sendError(reply: FastifyReply, request: FastifyRequest, status: number, code: string, message: string) {
  return reply.code(status).send({ error: { code, message, request_id: request.id } });
}

/** Role check for a route, enforced on the server (T9). Admin implies viewer rights. */
export function requireRole(...allowed: Role[]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const roles = request.session?.roles ?? [];
    const ok = roles.some((r) => allowed.includes(r) || (r === 'admin' && allowed.includes('viewer')));
    if (!ok) return sendError(reply, request, 403, 'forbidden', 'You do not have permission for this action.');
  };
}
