// loaddb logs in before it loads anything. With a user or password the
// database does not accept it stops there (ER_AU_REJECT_LOGIN -1385, or
// ER_AU_INVALID_PASSWORD -171), and CMS gives back its output lines, the
// engine's message among them, as the job's log ("loaddb failed with exit
// status: 3" alone in the note). Those lines tell the refused login apart,
// in English or Korean.
const LOGIN_REFUSED = [
  /ERROR CODE\s*=\s*-(1385|171)\b/,
  /Invalid username or password/i,
  /Incorrect or missing password/i,
  /유효하지 않은 사용자명 또는 비밀번호/,
  /패스워드를 확인하십시오/,
];

/** Whether a failed load job stopped at its login, before loading anything. */
export function loadLoginRefused(job) {
  const log = job?.result?.log;
  const texts = [job?.error?.message, job?.error?.cmsNote, ...(Array.isArray(log) ? log : [log])];
  return texts.some((text) => typeof text === 'string' && LOGIN_REFUSED.some((pattern) => pattern.test(text)));
}
