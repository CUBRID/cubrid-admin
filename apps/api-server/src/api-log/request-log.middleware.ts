import { Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { ApiLogEntry } from '@api-interfaces';
import { resolveClientIp } from '@util';
import { ApiLogService } from './api-log.service';
import { categoryOf, REQUEST_ACTION, REQUEST_SUBJECT, RequestAction } from './log-action.decorator';

/** What GlobalExceptionFilter leaves for this line on res.locals. */
export const ERROR_CODE_LOCAL = 'cwmErrorCode';
export const ERROR_TEXT_LOCAL = 'cwmErrorText';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Sign-ins and sign-ups are made before anyone is signed in: the log names the account they were for. */
const ACCOUNT_FROM_BODY = new Set(['auth.sign_in', 'auth.register']);
// The route parameters that name what an action was on, in the order shown.
// Not groupId: an internal id, no help to a reader.
const TARGET_PARAMS = ['dbname', 'bname', 'username', 'targetid', 'id', 'confname', 'jobId'];
// For an action that creates something, its name is in the body.
const TARGET_FROM_BODY: Record<string, string> = {
  'host.add': 'alias',
  'host.add_group': 'name',
  'host.change_group': 'name',
  'admin.create_account': 'id',
  'auth.register': 'id',
  'database.create': 'dbname',
};
// One route, two actions a reader tells apart: which one the body asked for.
const ACTION_FROM_BODY: Record<string, (body: Record<string, unknown>) => string | undefined> = {
  'admin.set_status': (b) => (b.status === 'disabled' ? 'admin.disable_account' : b.status === 'active' ? 'admin.enable_account' : undefined),
  'admin.set_role': (b) => (b.role === 'admin' ? 'admin.grant_admin' : b.role === 'user' ? 'admin.revoke_admin' : undefined),
  'ha.add_nodes': (b) => (b.action === 'plan' ? 'ha.plan_add_nodes' : undefined),
  'ha.apply_config': (b) => (b.action === 'plan' ? 'ha.plan_apply_config' : undefined),
};
const MAX_ERROR_TEXT = 300;
const MAX_PATH = 512;
// The path shown for a group of requests to no route: the first one's.
const MAX_SAMPLE_PATH = 200;
const NO_ROUTE = '(no route)';
// A user id or target comes from the request (a sign-in's id, a name in the body).
const MAX_FIELD = 128;
// A sign-in's or sign-up's id as stored: anyone can send it, but a real account's id is kept whole.
const MAX_ACCOUNT_IN_BODY = 1024;

/**
 * Text from the request, made safe for one log line: control characters
 * (a line break that would start a fake log line) shown escaped, and cut to
 * a length. Anyone can send it, signed in or not.
 */
export function oneLine(text: string, max = MAX_FIELD): string {
  // eslint-disable-next-line no-control-regex
  const escaped = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) =>
    c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t' : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
  return escaped.length > max ? `${escaped.slice(0, max)}…` : escaped;
}

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function targetOf(action: string | undefined, params: Record<string, string>, body: unknown): string | undefined {
  const parts = TARGET_PARAMS.map((k) => params[k]).filter((v): v is string => typeof v === 'string' && v !== '');
  const field = action ? TARGET_FROM_BODY[action] : undefined;
  const fromBody = field ? (body as Record<string, unknown> | undefined)?.[field] : undefined;
  if (parts.length === 0 && typeof fromBody === 'string' && fromBody.trim()) parts.push(fromBody.trim());
  return parts.length ? parts.join(' / ') : undefined;
}

export function refineAction(action: string | undefined, body: unknown): string | undefined {
  const refine = action ? ACTION_FROM_BODY[action] : undefined;
  return (refine && body && typeof body === 'object' ? refine(body as Record<string, unknown>) : undefined) ?? action;
}

/**
 * Which level a request's console line is written at: failures stand out,
 * and successful reads (most of the traffic is screens polling) only show
 * with LOG_LEVEL=debug. An expired session on a read is expected traffic.
 */
export function lineLevel(method: string, status: number): 'error' | 'warn' | 'log' | 'debug' {
  if (status >= 500) return 'error';
  if (status === 401 && READ_METHODS.has(method)) return 'debug';
  if (status >= 400) return 'warn';
  return READ_METHODS.has(method) ? 'debug' : 'log';
}

/** Whether a request goes in the API log: named actions, other changes, server failures. */
export function shouldRecord(method: string, status: number, tag: RequestAction | undefined): boolean {
  if (tag?.skip) return false;
  if (tag?.action) return true;
  return !READ_METHODS.has(method) || status >= 500;
}

/**
 * Whether a request from a client that is not signed in is counted in a
 * group: as above, and also refused reads (a scan for routes), but not a
 * read refused for an expired session, which every open browser makes.
 */
export function shouldRecordGrouped(method: string, status: number, tag: RequestAction | undefined): boolean {
  if (tag?.skip) return false;
  if (status === 401 && READ_METHODS.has(method)) return false;
  return shouldRecord(method, status, tag) || status >= 400;
}

/** The route's pattern (`/api/:hostUid/...`), the same for every request to it; none for a path no route has. */
function routeOf(req: Request): string | undefined {
  const route = (req as Request & { route?: { path?: unknown } }).route?.path;
  return typeof route === 'string' ? `${req.baseUrl ?? ''}${route}` : undefined;
}

/**
 * One console line for every API request, in place of the request and
 * response bodies logged before, and an API log entry for actions. Added
 * with app.use() before Nest's routes, so it sees every request, also those
 * a guard or the router refuses.
 *
 * `apiPrefix`: only paths under it are API requests (the web app's static
 * files are not logged). Null in the desktop app, which has no prefix.
 */
export function requestLogMiddleware(apiLog: ApiLogService, apiPrefix: string | null, logger = new Logger('Http')) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const path = (req.originalUrl ?? req.url ?? '').split('?')[0];
    if (apiPrefix !== null && path !== apiPrefix && !path.startsWith(`${apiPrefix}/`)) {
      next();
      return;
    }
    const startedAt = Date.now();
    const requestId = randomBytes(4).toString('hex');
    res.setHeader('X-Request-Id', requestId);

    res.once('finish', () => {
      const status = res.statusCode;
      const durationMs = Date.now() - startedAt;
      const tag = (req as unknown as Record<symbol, RequestAction | undefined>)[REQUEST_ACTION];
      const action = refineAction(tag?.action, req.body);
      const bodyId = (req.body as { id?: unknown } | undefined)?.id;
      const signedIn =
        (req as Request & { user?: { sub?: string } }).user?.sub ??
        ((req as unknown as Record<symbol, unknown>)[REQUEST_SUBJECT] as string | undefined);
      const accountInBody = action && ACCOUNT_FROM_BODY.has(action) && typeof bodyId === 'string' ? bodyId : undefined;
      // Stored whole (JSON keeps it on one line), so a search by the full id and
      // the host name lookup find it; cut short only on the console line.
      const user = signedIn ?? accountInBody?.slice(0, MAX_ACCOUNT_IN_BODY);
      // Anyone can send these, as often as they like: counted per client,
      // route and status a minute. Sign-ins and sign-ups keep a line each
      // (the rate limit bounds them), except those it refused.
      const grouped = signedIn === undefined && (accountInBody === undefined || status === 429);
      const errorCode = res.locals?.[ERROR_CODE_LOCAL] as string | undefined;
      const rawTarget = targetOf(action, tag?.params ?? {}, req.body);
      const target = rawTarget === undefined ? undefined : oneLine(rawTarget);

      const line = [
        user === undefined ? '-' : oneLine(user),
        req.method,
        oneLine(path, 512),
        status,
        formatDuration(durationMs),
        target,
        errorCode,
        requestId,
      ].filter((v) => v !== undefined && v !== '').join('  ');
      // A group's line is written once a minute instead (ApiLogService.flushGroups).
      logger[grouped && status < 500 ? 'debug' : lineLevel(req.method, status)](line);

      if (!(grouped ? shouldRecordGrouped : shouldRecord)(req.method, status, tag)) return;
      const errorText = res.locals?.[ERROR_TEXT_LOCAL] as string | undefined;
      const route = grouped ? routeOf(req) : undefined;
      const entry: ApiLogEntry = {
        at: new Date(startedAt).toISOString(),
        requestId,
        ...(user ? { user } : {}),
        ip: resolveClientIp(req),
        ...(action ? { action } : {}),
        category: categoryOf(action),
        method: req.method,
        path: route ?? oneLine(path, grouped ? MAX_SAMPLE_PATH : MAX_PATH),
        ...(tag?.params?.hostUid ? { hostUid: tag.params.hostUid } : {}),
        ...(target ? { target } : {}),
        status,
        ok: status < 400,
        durationMs,
        ...(status >= 400 && errorCode ? { errorCode } : {}),
        ...(status >= 400 && errorText ? { error: errorText.slice(0, MAX_ERROR_TEXT) } : {}),
      };
      if (grouped) apiLog.recordGrouped(entry, route ?? NO_ROUTE);
      else apiLog.record(entry);
    });
    next();
  };
}
