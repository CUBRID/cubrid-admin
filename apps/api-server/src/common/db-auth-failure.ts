import { CmsError } from '@error/cms/cms-error';

/**
 * The engine's answers when a database login is refused: ER_AU_INVALID_PASSWORD (-171, "Incorrect or missing
 * password.") and ER_AU_INVALID_USER (-165, 'User "x" is invalid.'). CMS passes the engine's text on in `note`.
 */
const DB_AUTH_FAILURE = /Incorrect or missing password|User "[^"]*" is invalid/i;

type DbAuthFailureListener = (userId: string, hostUid: string, dbname: string) => void;
const listeners = new Set<DbAuthFailureListener>();

/** Called with each database whose login a CMS answer refused (DatabaseUserService forgets that login). */
export function onDbAuthFailure(listener: DbAuthFailureListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * A CMS failure for a request on `request.dbname` that says the database refused the login: the listeners forget
 * that login, and the error says so (dbname, dbLoginCleared) so the screen shows the database as not logged in.
 * Any other error is returned as it is.
 */
export function noteDbAuthFailure<E>(error: E, userId: string, hostUid: string, request: { dbname?: unknown }): E {
  const dbname = request?.dbname;
  if (!(error instanceof CmsError) || typeof dbname !== 'string' || !dbname) return error;
  const data = error.additionalData as Record<string, any> | undefined;
  const note = data?.response?.note ?? data?.message;
  if (!forgetRefusedDbLogin(note, userId, hostUid, dbname)) return error;
  if (data) {
    data.dbname ??= dbname;
    data.dbLoginCleared = true;
  }
  return error;
}

/**
 * When `note` (a CMS failure text) says the database refused the login, the listeners forget that login on
 * `dbname`. True when it did; a background job uses this for a failure it records instead of throwing.
 */
export function forgetRefusedDbLogin(note: unknown, userId: string, hostUid: string, dbname: unknown): boolean {
  if (typeof dbname !== 'string' || !dbname || !DB_AUTH_FAILURE.test(String(note ?? ''))) return false;
  for (const listener of listeners) listener(userId, hostUid, dbname);
  return true;
}
