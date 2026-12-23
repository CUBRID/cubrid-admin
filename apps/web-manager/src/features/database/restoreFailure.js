// restoredb's -633 (ER_IO_NOT_A_BACKUP_OF_GIVEN_DATABASE): the backup was
// taken from another database with the same name. CMS keeps only the
// engine's message lines (it drops the "Time: ... ERROR CODE = -633" line),
// so the engine's own sentence, English or Korean, is what tells it apart.
const OTHER_DATABASE_BACKUP = [
  /is a backup of database .* instead of given database/,
  /가 아니라 .*에 대한 백업입니다/,
  /CODE\s*=\s*-633\b/,
];

/** Whether a failed restore job failed because its backup is of another database with the same name. */
export function isOtherDatabaseBackupFailure(err) {
  const jobError = err?.job?.error;
  const texts = [jobError?.cmsNote, jobError?.message, err?.message];
  return texts.some((text) => typeof text === 'string' && OTHER_DATABASE_BACKUP.some((pattern) => pattern.test(text)));
}

/**
 * The note a failed restore's result gives in place of the usual "could not be completed" line: the restore
 * dialog's -633 guidance, for a job continued in the background (`result`: the job result window's, with its
 * job `error` and `errorMessage`). Undefined for any other job or failure.
 */
export function restoreFailureNote(result, CM) {
  if (result?.type !== 'restore') return undefined;
  return isOtherDatabaseBackupFailure({ job: result, message: result.errorMessage }) ? CM.restoreOtherDbBackupGuidance.join(' ') : undefined;
}
