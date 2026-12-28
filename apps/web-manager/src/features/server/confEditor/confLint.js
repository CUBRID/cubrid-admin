import { isUnreadableConfTextProblem, validateConfText } from '@api-interfaces';
import { confProblemText } from '../../../infrastructure/errors/paramIssueText';

const SCHEMA_OF = { cubridconf: 'database', haconf: 'database', brokerconf: 'broker', cmconf: 'cm' };

/**
 * Underlines for a conf text: the same check the server runs on save
 * (validateConfText — unknown keys, values out of range, a key twice in a
 * section, ...), only shown. Each problem marks its key on its line, or the
 * whole line when it names no key. What the engine cannot read at all (the
 * server refuses the save) is an error; every other problem is a warning: the
 * file is saved with it, for the user to check. cubrid_ha.conf is saved with
 * every problem, a line the engine cannot read included, so all of its
 * problems are warnings.
 *
 * @returns {{ from: number, to: number, severity: 'error'|'warning', message: string }[]}
 */
export function confDiagnostics(CM, doc, kind, paramSchemas) {
  // databases.txt is not a key=value file; the server does not check it either.
  if (!paramSchemas || kind === 'databases') return [];
  // cubrid_ha.conf: the editor does not read cubrid.conf, which may set
  // ha_replica_list; as the server does when it cannot tell, the per-node
  // checks only warn here.
  const options = kind === 'haconf' ? { replicaListElsewhere: true } : {};
  const problems = validateConfText(paramSchemas[SCHEMA_OF[kind]] ?? [], doc.toString(), kind, paramSchemas.knownKeys, options);
  const refusedOnSave = (problem) => kind !== 'haconf' && isUnreadableConfTextProblem(problem);
  return problems.map((problem) => {
    const line = problem.lineNo && problem.lineNo <= doc.lines ? doc.line(problem.lineNo) : doc.line(1);
    let from = line.from;
    let to = line.to;
    const at = problem.key ? line.text.indexOf(problem.key) : -1;
    if (at >= 0) {
      from = line.from + at;
      to = from + problem.key.length;
    }
    return {
      from,
      to: Math.max(to, from),
      severity: refusedOnSave(problem) ? 'error' : 'warning',
      // The underline is on the line already; leave out the "Line N:" prefix.
      message: confProblemText({ ...problem, lineNo: undefined }, CM),
    };
  });
}
