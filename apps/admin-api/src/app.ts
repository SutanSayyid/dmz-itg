import { randomUUID } from 'node:crypto';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { writeAudit } from '@igw/core';
import type { AdminConfig } from './config';
import { requireRole, sendError } from './http';
import type { OidcProvider } from './oidc';
import { registerConnectorRoutes } from './routes/connectors';
import { registerExploreRoutes } from './routes/explore';
import { registerPublishRoutes } from './routes/publish';
import { registerQueryRoutes } from './routes/queries';
import { registerGatewayRoutes } from './routes/gateway';
import {
  createSession,
  deleteSession,
  loadSession,
  resolveRoles,
  randomToken,
  safeEqual,
  sha256,
  type Session,
} from './session';

export { requireRole, sendError } from './http';

declare module 'fastify' {
  interface FastifyRequest {
    session: Session | null;
  }
  interface FastifyContextConfig {
    /** Route reachable without a session (login, callback, health). */
    public?: boolean;
  }
}

export interface AppDeps {
  config: AdminConfig;
  pool: Pool;
  /** Pool for the explorer-only login (Phase 6). Absent: Explore answers 503. */
  explorer?: Pool;
  oidc: OidcProvider;
  /** Where logs go (default stdout). Tests pass a stream to inspect redaction. */
  logStream?: NodeJS.WritableStream;
  /** Tests only: register extra routes (e.g. a fake admin-only write for S12). Never used by server.ts. */
  extraRoutes?: (app: FastifyInstance) => void;
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Only same-site relative paths: blocks open redirects such as //evil.example or /\evil. */
export function sanitizeReturnTo(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512) return '/';
  return /^\/(?![/\\])[\x21-\x7e]*$/.test(value) ? value : '/';
}


/** Strip query strings from logged auth URLs: the callback carries the OIDC code and state. */
function logUrl(url: string): string {
  return url.startsWith('/api/auth/') ? url.split('?')[0]! : url;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, pool, oidc } = deps;
  const sessionCookie = config.secure ? '__Host-igw_session' : 'igw_session';
  const loginCookie = config.secure ? '__Secure-igw_login' : 'igw_login';
  const redirectUri = `${config.publicOrigin}/api/auth/callback`;

  const app = Fastify({
    logger: {
      level: 'info',
      ...(deps.logStream ? { stream: deps.logStream } : {}),
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers["x-api-key"]',
          'req.headers["x-csrf-token"]',
          'res.headers["set-cookie"]',
        ],
        censor: '[redacted]',
      },
      serializers: {
        req: (req: FastifyRequest) => ({ id: req.id, method: req.method, url: logUrl(req.url) }),
      },
    },
    genReqId: () => randomUUID(),
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
    connectionTimeout: 10_000,
    requestTimeout: 10_000,
    routerOptions: { ignoreTrailingSlash: false },
  });

  app.decorateRequest('session', null);
  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        // Only over https: on http://localhost it would rewrite our own redirects to https and break sign-in.
        upgradeInsecureRequests: config.secure ? [] : null,
      },
    },
    hsts: config.secure ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' },
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  // Uniform errors, no stack traces or internals (T7).
  app.setErrorHandler((err: { statusCode?: number; validation?: unknown; message?: string }, request, reply) => {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) request.log.error({ err }, 'unhandled error');
    const code = err.validation ? 'bad_request' : status === 500 ? 'internal' : 'bad_request';
    const message = status === 500 ? 'Something went wrong.' : 'The request was not valid.';
    return sendError(reply, request, status, code, message);
  });
  app.setNotFoundHandler((request, reply) => sendError(reply, request, 404, 'not_found', 'Not found.'));

  // Authentication + CSRF for everything not marked public (deny by default).
  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.config?.public) return;

    const token = request.cookies[sessionCookie];
    const session = token ? await loadSession(pool, token, config.sessionIdleSeconds) : null;
    if (!session) {
      if (token) reply.clearCookie(sessionCookie, { path: '/' });
      return sendError(reply, request, 401, 'unauthenticated', 'Sign in to continue.');
    }
    request.session = session;

    if (UNSAFE_METHODS.has(request.method)) {
      const origin = request.headers.origin;
      const csrf = request.headers['x-csrf-token'];
      if (origin !== config.publicOrigin || typeof csrf !== 'string' || !safeEqual(csrf, session.csrfToken)) {
        return sendError(reply, request, 403, 'csrf', 'The request was refused. Reload the page and try again.');
      }
    }
  });

  app.get('/api/health', { config: { public: true } }, (_request, reply) => reply.send({ status: 'ok' }));

  // --- OIDC login (US-01, S10, S11) -----------------------------------------
  app.get<{ Querystring: { return_to?: string } }>(
    '/api/auth/login',
    { config: { public: true } },
    async (request, reply) => {
      const returnTo = sanitizeReturnTo(request.query.return_to);
      const { url, state, nonce, codeVerifier } = await oidc.startLogin(redirectUri);
      const loginId = randomToken();
      await pool.query('DELETE FROM oidc_login_states WHERE expires_at < now()');
      await pool.query(
        `INSERT INTO oidc_login_states (id_hash, state, nonce, code_verifier, return_to) VALUES ($1, $2, $3, $4, $5)`,
        [sha256(loginId), state, nonce, codeVerifier, returnTo],
      );
      // Lax, not Strict: the IdP redirects back cross-site, and Strict cookies are not sent on that navigation.
      reply.setCookie(loginCookie, loginId, {
        httpOnly: true,
        secure: config.secure,
        sameSite: 'lax',
        path: '/api/auth',
        maxAge: 600,
      });
      return reply.redirect(url.href, 302);
    },
  );

  app.get('/api/auth/callback', { config: { public: true } }, async (request, reply) => {
    const loginId = request.cookies[loginCookie];
    reply.clearCookie(loginCookie, { path: '/api/auth' });
    const failed = () =>
      reply
        .code(400)
        .type('text/html; charset=utf-8')
        .send('<!doctype html><title>Sign-in failed</title><p>Sign-in failed or expired. <a href="/">Try again</a>.</p>');

    if (!loginId) return failed();
    // Single use: the row is deleted as it is read, so a callback cannot be replayed.
    const { rows } = await pool.query<{ state: string; nonce: string; code_verifier: string; return_to: string }>(
      `DELETE FROM oidc_login_states WHERE id_hash = $1 AND expires_at > now()
       RETURNING state, nonce, code_verifier, return_to`,
      [sha256(loginId)],
    );
    const pending = rows[0];
    if (!pending) return failed();

    let claims;
    try {
      // Built from our configured origin, never from the Host header.
      const currentUrl = new URL(request.url, config.publicOrigin);
      claims = await oidc.finishLogin(currentUrl, {
        state: pending.state,
        nonce: pending.nonce,
        codeVerifier: pending.code_verifier,
      });
    } catch (err) {
      // The OAuth error code (e.g. invalid_client, invalid_grant) says which check failed; it holds no secrets.
      const code = err instanceof Error && 'error' in err && typeof err.error === 'string' ? err.error.slice(0, 40) : undefined;
      request.log.warn({ reason: err instanceof Error ? err.name : 'unknown', code }, 'OIDC callback rejected');
      await writeAudit(pool, { actorType: 'system', actorId: 'oidc', action: 'auth.login_failed', ip: request.ip, details: code ? { code } : {} });
      return failed();
    }

    const roles = resolveRoles(claims, config);
    if (roles.length === 0) {
      await writeAudit(pool, {
        actorType: 'admin',
        actorId: claims.username,
        action: 'auth.login_denied',
        ip: request.ip,
        // Which check failed, without recording the email itself here.
        details: {
          reason:
            config.roles.source === 'groups'
              ? 'not in an admin or viewer group'
              : !claims.emailVerified
                ? 'email not verified by the sign-in provider'
                : 'email not on ROLE_ADMIN_EMAILS or ROLE_VIEWER_EMAILS',
          ...(config.roles.source === 'emails' ? { claims: claims.diag } : {}),
        },
      });
      return reply.redirect('/no-access', 302);
    }

    const { token } = await createSession(pool, {
      userSub: claims.sub,
      username: claims.username,
      email: claims.email,
      roles,
      ip: request.ip,
      maxSeconds: config.sessionMaxSeconds,
    });
    await writeAudit(pool, {
      actorType: 'admin',
      actorId: claims.username,
      action: 'auth.login',
      ip: request.ip,
      details: { roles },
    });
    reply.setCookie(sessionCookie, token, { httpOnly: true, secure: config.secure, sameSite: 'strict', path: '/' });
    // A same-origin follow-up navigation, so the Strict session cookie is sent on it
    // (a plain 302 at the end of a cross-site redirect chain would arrive without it).
    const target = escapeHtml(pending.return_to);
    return reply
      .type('text/html; charset=utf-8')
      .send(`<!doctype html><meta http-equiv="refresh" content="0;url=${target}"><title>Signed in</title><a href="${target}">Continue</a>`);
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const session = request.session!;
    await deleteSession(pool, session.idHash);
    await writeAudit(pool, { actorType: 'admin', actorId: session.username, action: 'auth.logout', ip: request.ip });
    reply.clearCookie(sessionCookie, { path: '/' });
    const logoutUrl = await oidc.endSessionUrl(`${config.publicOrigin}/signed-out`);
    return { logout_url: logoutUrl.href };
  });

  /** Ends the IdP's own session for someone who has no gateway session (the No access page). */
  app.get('/api/auth/sso-logout', { config: { public: true } }, async (_request, reply) => {
    const logoutUrl = await oidc.endSessionUrl(`${config.publicOrigin}/signed-out`);
    return reply.redirect(logoutUrl.href, 302);
  });

  app.get('/api/me', { preHandler: requireRole('viewer') }, (request, reply) => {
    const s = request.session!;
    return reply.send({
      user: { username: s.username, email: s.email },
      roles: s.roles,
      csrf_token: s.csrfToken,
      session: { idle_timeout_minutes: config.sessionIdleSeconds / 60 },
    });
  });

  registerGatewayRoutes(app, { pool, pepper: config.pepper });
  registerConnectorRoutes(app, {
    pool,
    encryptionKey: config.encryptionKey,
    pepper: config.pepper,
    dataApiUrl: config.dataApiUrl,
    googleServiceAccountEmail: config.googleServiceAccountEmail,
    puller: config.puller,
  });
  registerExploreRoutes(app, { pool, explorer: deps.explorer });
  registerPublishRoutes(app, { pool, puller: config.puller });
  registerQueryRoutes(app, { pool, explorer: deps.explorer });

  deps.extraRoutes?.(app);
  return app;
}
