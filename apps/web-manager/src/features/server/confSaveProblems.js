import { confProblemText } from '../../infrastructure/errors/paramIssueText';

/**
 * The server re-validates every raw conf save (cubrid.conf, broker.conf,
 * cm.conf) and answers a rejected one with 400 and a `problems` list —
 * `{ lineNo, key, section, code, params, message }` per offending line. This
 * turns that list into readable "Line N: [section] key — reason" strings in
 * the UI language for the status modal, or returns null when the failure
 * wasn't a validation rejection.
 */
export function confSaveProblems(err) {
  const problems = err?.response?.data?.data?.problems;
  if (!Array.isArray(problems) || problems.length === 0) return null;
  return problems.map((problem) => confProblemText(problem));
}

/**
 * Whether a save went through with a problem the rules do not accept (its severity is not 'warning': an unknown
 * key, a value out of range or in the wrong form). The server saves it anyway; the screen asks to check it.
 */
export const confSaveUnverified = (result) => Array.isArray(result?.warningProblems)
  && result.warningProblems.some((problem) => problem?.severity !== 'warning');

/** A successful save's warnings, worded from warningProblems when the server sends them. */
export const confSaveWarnings = (result) => (Array.isArray(result?.warningProblems)
  ? result.warningProblems.map((problem) => confProblemText(problem))
  : result?.warnings ?? []);

// CMS refused the save because the account is not a CMS admin: setsysparam
// writes cm.conf and databases.txt only for an account with admin authority
// (cm_job_task.cpp ts_set_sysparam: "... (ADMIN is required)").
export const isConfSaveAdminRequired = (err) => /ADMIN is required/.test(
  String(err?.response?.data?.note ?? err?.response?.data?.message ?? ''),
);

// The server turned the save away because the file on the host changed
// after the editor loaded it (409 CHANGED_SINCE_LOADED).
export const isConfChangedSinceLoaded = (err) => err?.response?.data?.data?.code === 'CHANGED_SINCE_LOADED';
