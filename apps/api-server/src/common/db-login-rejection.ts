import { ValidationError } from '@error/validation/validation-error';
import { isCmsStatusFailure } from './decorators/handle-cms-status-errors.decorator';

/**
 * CMS keeps the database login made by dbmtuserlogin and uses it for every
 * task on that database. Once the password changes outside Admin, those tasks
 * fail with "Incorrect or missing password." while Admin still counts the
 * database as logged in. This spots that answer, tells the login cache
 * (DatabaseUserService) to drop the login, and turns it into
 * MISSING_DB_CREDENTIALS, which the client treats as logged out.
 */

/**
 * `requestStartedAt`: when the rejected request was sent. A login CMS accepted
 * after that is newer than the one it rejected and must be kept.
 */
type DbLoginRejectedListener = (userId: string, hostUid: string, dbname: string, requestStartedAt: number) => void;

const listeners = new Set<DbLoginRejectedListener>();

// The engine's messages for ER_AU_INVALID_PASSWORD (-171) and, since 11.5,
// ER_AU_REJECT_LOGIN (-1385), in the languages CMS may run in (CUBRID_MSG_LANG).
// A CMS running in EUC-KR is not matched: that waits for CMS error codes.
const REJECTED_PASSWORD_NOTE =
  /incorrect or missing password|invalid username or password|패스워드를 확인하십시오|유효하지 않은 사용자명 또는 비밀번호/i;

/** Registers `listener` for rejected database logins; returns its removal. */
export function onDbLoginRejected(listener: DbLoginRejectedListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether a CMS response is a failure because CMS rejected the database password. */
export function isDbPasswordRejected(response: unknown): boolean {
  if (!isCmsStatusFailure(response)) return false;
  const note = (response as { note?: unknown }).note;
  return typeof note === 'string' && REJECTED_PASSWORD_NOTE.test(note);
}

/** MISSING_DB_CREDENTIALS for a database whose login CMS no longer accepts. */
export function dbLoginRejectedError(dbname: string): ValidationError {
  return ValidationError.MissingDBCredentials(dbname, ['id', 'password'], {
    reason: 'credentialsRejected',
    message: `The password for database ${dbname} no longer works. Log in again.`,
  });
}

/** Tells every listener that the login of `dbname` was rejected. */
export function noteDbLoginRejected(userId: string, hostUid: string, dbname: string, requestStartedAt: number): void {
  listeners.forEach((listener) => listener(userId, hostUid, dbname, requestStartedAt));
}

/**
 * Throws dbLoginRejectedError when CMS rejected the password of the database
 * login a request relied on. A request that sends a password of its own
 * (a login, a password check, a DBA password) is left alone: CMS rejected
 * that password, not the login.
 */
export function checkDbLoginRejected(
  userId: string,
  hostUid: string,
  request: object,
  response: unknown,
  requestStartedAt: number
): void {
  const dbname = (request as { dbname?: unknown }).dbname;
  if (typeof dbname !== 'string' || !dbname) return;
  if (sendsOwnPassword(request)) return;
  if (!isDbPasswordRejected(response)) return;
  noteDbLoginRejected(userId, hostUid, dbname, requestStartedAt);
  throw dbLoginRejectedError(dbname);
}

// Tasks that always authenticate with the password they carry, even an empty
// one (a user without a password): a rejection is about that password.
// unloaddb: CMS checks the dbuser/dbpasswd it is sent, never the database login.
const OWN_PASSWORD_TASKS = new Set(['dbmtuserlogin', 'userverify', 'loaddb', 'unloaddb']);

function sendsOwnPassword(request: object): boolean {
  const task = (request as { task?: unknown }).task;
  if (typeof task === 'string' && OWN_PASSWORD_TASKS.has(task)) return true;
  // Elsewhere an empty password field (gettransactioninfo's legacy dbpasswd)
  // is not used: CMS falls back to the database login.
  return Object.entries(request).some(([key, value]) => /passw/i.test(key) && value !== undefined && value !== '');
}
