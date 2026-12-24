// The server answers MISSING_DB_CREDENTIALS with reason "credentialsRejected"
// when CMS rejected a database's login password, e.g. after the password was
// changed outside Admin. The login is gone on the server; the client offers
// the login dialog so the user can enter the new password.
export const DB_LOGIN_REJECTED_REASON = 'credentialsRejected';

export function isDbLoginRejected(err) {
  const body = err?.response?.data;
  const data = body?.data ?? body;
  return data?.code === 'MISSING_DB_CREDENTIALS' && data?.reason === DB_LOGIN_REJECTED_REASON;
}
