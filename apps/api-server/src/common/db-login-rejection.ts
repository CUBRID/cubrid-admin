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

type DbLoginRejectedListener = (userId: string, hostUid: string, dbname: string) => void;

const listeners = new Set<DbLoginRejectedListener>();

const REJECTED_PASSWORD_NOTE = /incorrect or missing password/i;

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
export function noteDbLoginRejected(userId: string, hostUid: string, dbname: string): void {
  listeners.forEach((listener) => listener(userId, hostUid, dbname));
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
  response: unknown
): void {
  const dbname = (request as { dbname?: unknown }).dbname;
  if (typeof dbname !== 'string' || !dbname) return;
  if (sendsOwnPassword(request)) return;
  if (!isDbPasswordRejected(response)) return;
  noteDbLoginRejected(userId, hostUid, dbname);
  throw dbLoginRejectedError(dbname);
}

function sendsOwnPassword(request: object): boolean {
  return Object.entries(request).some(([key, value]) => /passw/i.test(key) && value !== undefined);
}
