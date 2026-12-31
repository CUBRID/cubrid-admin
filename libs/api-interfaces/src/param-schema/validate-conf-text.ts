import { ParamSchemaEntry } from './param-schema-entry';
import { parseConfText } from './parse-conf-text';
import { checkEffectiveParams } from './validate-effective-params';
import { EngineKnownKeys } from './engine-known-keys';
import { DEPRECATED_PARAM_REPLACEMENTS } from './deprecated-param-replacements';
import { validateCmConfText } from './validate-cm-conf-text';
import { CM_ALL_VERSIONS_KEYS, CM_LONG_VALUE_LIMITS, CM_PENDING_PARAM_SCHEMA, CM_TEMPLATE_ONLY_KEYS } from './cm-unreleased-keys';
import { parseGuardInt } from './validate-param-value';
import { resolveBrokerKeyGuards } from './broker-key-guards';
import { splitConfList } from './conf-list';

export type ConfFileKind = 'cubridconf' | 'brokerconf' | 'cmconf' | 'haconf';

export interface ConfTextProblem {
  lineNo?: number;
  key?: string;
  message: string;
  /** `warning` never blocks a save; everything else does. */
  severity?: 'error' | 'warning';
  /**
   * What the problem is, for a client that shows its own text: a value check
   * code (ParamValueIssue: MIN, NOT_ONE_OF, REQUIRED, CROSS_FIELD, ...) or a
   * file check code — SYNTAX_LINE_TOO_LONG {max}, SYNTAX_NOT_KEY_VALUE,
   * DEPRECATED_KEY {replacedBy?}, UNKNOWN_KEY {catalogVersion},
   * UNKNOWN_KEY_UNCATALOGUED, DUPLICATE_KEY {laterLineNo},
   * MISSING_COMMON_SECTION, BROKER_PORT_DUPLICATE {port, otherSection},
   * SHM_ID_DUPLICATE {otherSection}, SHM_ID_SAME_AS_MASTER, cubrid_ha.conf's
   * HA_CONF_NOT_HA_KEY, HA_CONF_SECTION_NOT_READ, HA_NODE_LIST_FORMAT,
   * HA_COPY_SYNC_MODE_TOO_FEW {nodes, modes} and HA_COPY_SYNC_MODE_WORD
   * {value}, and cm.conf's
   * CM_NO_VALUE, CM_NOT_READ, CM_NOT_READ_BY_VERSION, CM_UNKNOWN_KEY, CM_TOO_LONG {max}, CM_LINE_TOO_LONG {max}.
   */
  code?: string;
  /** The values `message` is built from, for `code`. */
  params?: Record<string, unknown>;
  /** The section the line is in (cubrid.conf / broker.conf). */
  section?: string;
}

const COMMON_SECTION: Record<Exclude<ConfFileKind, 'cmconf'>, string> = { cubridconf: 'common', brokerconf: 'broker', haconf: 'common' };

/**
 * The sections the engine reads from cubrid_ha.conf (system_parameter.c
 * prm_read_and_parse_ini_file without SYSPRM_IGNORE_HA): [common],
 * [standalone] (SA mode) and [%host|*] / [%host|user]. Not [service] or [@db],
 * and not [%host] or [%host|]: the engine looks a host's sections up by the
 * whole name "%<host>|*" and "%<host>|<user>" (prm_section_cmp compares the
 * length too), so those never match.
 */
export const haConfSectionRead = (name: string | null) =>
  name === null || name === 'common' || name === 'standalone' || /^%[^|]+\|.+$/.test(name);

// Broker guards for a caller with no host version (no `knownKeys`): the
// newest released line's rules (11.4), which is also what this check used
// before it became version-aware. develop's narrower APPL_SERVER table is
// not released yet; the server always passes the host's own rules.
const FALLBACK_BROKER_GUARDS = resolveBrokerKeyGuards('11.4');

export interface ValidateConfTextOptions {
  /**
   * cubrid_ha.conf: whether cubrid.conf (read before it) may set
   * ha_replica_list — true when it does or when that is not known. With a
   * replica list this host may be a replica, which does not read
   * ha_copy_sync_mode, so its checks only warn.
   */
  replicaListElsewhere?: boolean;
  /**
   * cubrid_ha.conf: the host's cubrid.conf, when it could be read. The engine
   * loads it first and cubrid_ha.conf over it, so an ha_node_list or
   * ha_copy_sync_mode only cubrid.conf sets is checked with this file's.
   */
  cubridConf?: string | string[];
}

/**
 * Validates a whole hand-edited cubrid.conf / cubrid_broker.conf / cm.conf text —
 * the raw text editors' save check (client) and its server-side re-check
 * both run this, so the two can't drift. Parses with the engine's own
 * INI rules (`parseConfText`), then checks every key against the
 * engine's own key list (`knownKeys`, when given) and every section
 * independently through `validateEffectiveParams`.
 */
export function validateConfText(
  schema: ParamSchemaEntry[],
  input: string | string[],
  kind: ConfFileKind,
  knownKeys?: EngineKnownKeys,
  options: ValidateConfTextOptions = {}
): ConfTextProblem[] {
  // cm.conf is read by CMS with its own line reader, not the engine's INI
  // parser, and has no sections (see validate-cm-conf-text.ts).
  if (kind === 'cmconf') {
    return validateCmConfText(input, { schema, pending: CM_PENDING_PARAM_SCHEMA, templateOnly: CM_TEMPLATE_ONLY_KEYS, allVersions: CM_ALL_VERSIONS_KEYS, longValues: CM_LONG_VALUE_LIMITS });
  }
  const { sections, syntaxErrors } = parseConfText(input);
  const problems: ConfTextProblem[] = syntaxErrors.map(({ lineNo, message, code, params }) => ({ lineNo, message, code, ...(params ? { params } : {}) }));
  const commonSection = COMMON_SECTION[kind];
  const schemaByKey = new Map(schema.map((entry) => [entry.key.toLowerCase(), entry]));

  const databaseFile = kind === 'cubridconf' || kind === 'haconf';
  const known = knownKeys && new Set(databaseFile ? knownKeys.database : knownKeys.broker);
  const deprecated = new Set(databaseFile ? knownKeys?.databaseDeprecated ?? [] : []);
  // cubrid_ha.conf: known keys the engine skips there (not PRM_FOR_HA) are not
  // checked for their value; without the list (an older payload) all are.
  const haKeys = kind === 'haconf' && knownKeys?.databaseHa ? new Set(knownKeys.databaseHa) : null;
  for (const section of sections) {
    if (kind === 'haconf' && !haConfSectionRead(section.name)) {
      for (const { key, lineNo } of section.entries) {
        problems.push({
          lineNo, key, severity: 'warning', code: 'HA_CONF_SECTION_NOT_READ', section: section.name ?? commonSection,
          message: `[${section.name}] ${key} — the engine does not read [${section.name}] from cubrid_ha.conf, so this line has no effect.`,
        });
      }
      continue;
    }
    const skipped = new Set<number>();
    if (known) {
      for (const { key, lineNo } of section.entries) {
        // cubrid.conf's [service] keys are looked up as "service::<key>"
        // (prm_load_by_section with ignore_section=false), so a normal
        // parameter there is unknown, and `server=`/`service=` anywhere
        // else is too.
        const lookup = kind === 'cubridconf' && section.name === 'service' ? `service::${key}` : key;
        if (known.has(lookup.toLowerCase())) {
          if (haKeys && !haKeys.has(lookup.toLowerCase())) {
            skipped.add(lineNo);
            problems.push({
              lineNo, key, severity: 'warning', code: 'HA_CONF_NOT_HA_KEY', section: section.name ?? commonSection,
              message: `[${section.name ?? commonSection}] ${key} — not an HA parameter; the engine skips it in cubrid_ha.conf, so set it in cubrid.conf.`,
            });
            continue;
          }
          // The engine loads a deprecated key but reports it (PRM_ERR_DEPRICATED).
          if (deprecated.has(lookup.toLowerCase())) {
            const replacedBy = DEPRECATED_PARAM_REPLACEMENTS[lookup.toLowerCase()];
            problems.push({
              lineNo, key, severity: 'warning', code: 'DEPRECATED_KEY', section: section.name ?? commonSection,
              ...(replacedBy ? { params: { replacedBy } } : {}),
              message: `[${section.name ?? commonSection}] ${key} — deprecated${replacedBy ? `; use ${replacedBy} instead` : ''}.`,
            });
          }
          continue;
        }
        problems.push(knownKeys.strict
          ? {
            lineNo, key, code: 'UNKNOWN_KEY', section: section.name ?? commonSection, params: { catalogVersion: knownKeys.catalogVersion },
            message: `[${section.name ?? commonSection}] ${key} — not a parameter of CUBRID ${knownKeys.catalogVersion}; the engine refuses to load a file with an unknown key.`,
          }
          : {
            lineNo, key, severity: 'warning', code: 'UNKNOWN_KEY_UNCATALOGUED', section: section.name ?? commonSection,
            message: `[${section.name ?? commonSection}] ${key} — not found in any catalogued engine version close to this host's; the engine refuses to load a file with an unknown key, so check the spelling.`,
          });
      }
    }
    // ini_parser lowercases keys and overwrites a repeated key in the same
    // section without any error, so only the last line takes effect.
    const lastLineByKey = new Map<string, number>();
    for (const { key, lineNo } of [...section.entries].reverse()) {
      const lower = key.toLowerCase();
      const laterLineNo = lastLineByKey.get(lower);
      if (laterLineNo === undefined) {
        lastLineByKey.set(lower, lineNo);
      } else {
        problems.push({
          lineNo, key, severity: 'warning', code: 'DUPLICATE_KEY', section: section.name ?? commonSection, params: { laterLineNo },
          message: `[${section.name ?? commonSection}] ${key} — set again on line ${laterLineNo}; this line is ignored and the later value is used.`,
        });
      }
    }
    const isCommonSection = section.name === null || section.name === commonSection;
    const sectionValues: Record<string, string> = {};
    const sectionLineNos: Record<string, number> = {};
    // Keys the schema doesn't cover still get the engine's own type rules
    // (from the catalog) so an empty or unparsable value isn't saved.
    const generated: ParamSchemaEntry[] = [];
    for (const { key, value, lineNo } of section.entries) {
      if (skipped.has(lineNo)) continue;
      let entry = schemaByKey.get(key.toLowerCase());
      if (!entry && databaseFile && section.name !== 'service') {
        const guard = knownKeys?.databaseGuards?.[key.toLowerCase()];
        if (guard) {
          entry = { key: key.toLowerCase(), category: 'advanced', guard };
          generated.push(entry);
        }
      }
      // broker.conf keys the schema doesn't cover, read only per broker.
      if (!entry && kind === 'brokerconf' && section.name?.startsWith('%') && (!known || known.has(key.toLowerCase()))) {
        const guard = (knownKeys?.brokerGuards ?? FALLBACK_BROKER_GUARDS)[key.toUpperCase()];
        if (guard) {
          entry = { key: key.toUpperCase(), category: 'advance', guard };
          generated.push(entry);
        }
      }
      if (!entry) continue;
      sectionValues[entry.key] = value;
      sectionLineNos[entry.key] = lineNo;
    }
    const generatedKeys = new Set(generated.map((e) => e.key));
    const sectionErrors = checkEffectiveParams([...schema, ...generated], sectionValues, {
      isCommonSection,
      commonSectionLabel: commonSection,
      emptyValueIsError: true,
      emptyIntIsZero: kind === 'brokerconf',
      sysprmKeywords: databaseFile,
      skipSectionPlacement: databaseFile && section.name !== null && (section.name === 'standalone' || section.name.startsWith('%')),
    });
    for (const [key, issue] of Object.entries(sectionErrors)) {
      const lineNo = sectionLineNos[key] ?? section.lineNo;
      const lenient = generatedKeys.has(key) && !knownKeys?.strict;
      problems.push({
        lineNo, key, code: issue.code, section: section.name ?? commonSection,
        ...(issue.params ? { params: issue.params } : {}),
        message: `[${section.name ?? commonSection}] ${key} — ${issue.message}`,
        ...(lenient ? { severity: 'warning' as const } : {}),
      });
    }
  }

  // broker_config.c reads MASTER_SHM_ID from [broker] and fails the whole
  // load when it's 0 — which is also what a missing [broker] section
  // yields. The per-section checks above never see a section that isn't there.
  if (kind === 'brokerconf' && !sections.some((s) => s.name === commonSection)) {
    problems.push({
      code: 'MISSING_COMMON_SECTION', section: commonSection,
      message: `Missing [${commonSection}] section — the broker cannot start without it (MASTER_SHM_ID).`,
    });
  }

  if (kind === 'brokerconf') problems.push(...brokerCollisions(sections, commonSection));
  if (kind === 'haconf') {
    // The engine skips ha_copy_sync_mode on a host listed in ha_replica_list,
    // and which host that is is not known here: with a replica list (here or
    // possibly in cubrid.conf) the per-node checks only warn.
    const mayBeReplica = Boolean(options.replicaListElsewhere) || sections.some((s) => haConfSectionRead(s.name)
      && s.entries.some((e) => e.key.toLowerCase() === 'ha_replica_list' && haGroupHosts(e.value).length > 0));
    // One problem per line and code, an error over a warning.
    const byLine = new Map<string, ConfTextProblem>();
    for (const problem of haNodeListProblems(sections, commonSection, mayBeReplica, options.cubridConf)) {
      const id = `${problem.lineNo}:${problem.code}`;
      const earlier = byLine.get(id);
      if (!earlier || (earlier.severity === 'warning' && problem.severity !== 'warning')) byLine.set(id, problem);
    }
    problems.push(...byLine.values());
  }

  return problems.sort((a, b) => (a.lineNo ?? 0) - (b.lineNo ?? 0));
}

const COPY_SYNC_MODES = ['async', 'semisync', 'sync'];

type ConfSections = ReturnType<typeof parseConfText>['sections'];
/** `inherited`: the entry is cubrid.conf's, not the checked cubrid_ha.conf's. */
type ConfEntry = ConfSections[number]['entries'][number] & { section: string; inherited?: true };

/** The hosts of a "group@host[:host...]" value, as util_split_ha_node splits it: none without a group. */
function haGroupHosts(value: string): string[] {
  const at = value.indexOf('@');
  return at > 0 ? splitConfList(value.slice(at + 1)) : [];
}

/**
 * Whether a cubrid.conf text sets ha_replica_list where `cubrid heartbeat`
 * reads it: before any section, [common] or [standalone] (cubrid.conf is
 * loaded with SYSPRM_IGNORE_HA, so no [%host] sections).
 */
export function cubridConfSetsHaReplicaList(input: string | string[]): boolean {
  return parseConfText(input).sections
    .filter((s) => s.name === null || ['common', 'standalone'].includes(s.name.toLowerCase()))
    .some((s) => s.entries.some((e) => e.key.toLowerCase() === 'ha_replica_list' && haGroupHosts(e.value).length > 0));
}

// util_common.c util_make_ha_conf, run by every `cubrid heartbeat` command
// (util_service.c: start, stop, status, list, reload, copylogdb, applylogdb):
// ha_node_list is "group@host[:host...]" (util_split_ha_node: no group or no
// host fails), and unless this host is a replica, a non-empty
// ha_copy_sync_mode needs one mode for each of those hosts, in order (more
// modes than hosts are not read), each async, semisync or sync in any case
// (copylogdb_keyword, strcasecmp). DEFAULT (any case) is the default value,
// empty: every host sync.
//
// Checked on the values each host ends up with. `cubrid` is an SA-mode
// program and HA is on, so it loads cubrid_ha.conf in stages: [common],
// [standalone], this host's [%host|*], and [%host|<login name>] when the login
// name can be read (system_parameter.c prm_read_and_parse_ini_file). Each
// stage walks the whole table and applies the lines before any section again,
// ahead of its own section's lines (prm_load_by_section, key[0] == ':'), and
// the table keeps the order keys first appear (ini_parser.c), so those lines
// come first in every stage. A host without a section of its own therefore
// gets [common], then [standalone], then the lines before any section; a host
// with one gets its [%host|*] over that, and, if the user stage runs, the
// lines before any section and [%host|user] once more. Which user runs
// `cubrid heartbeat` is not known here: a problem only some of those orders
// have is a warning. The values without any host section are reported only
// when a host named in ha_node_list (as any host reads it) has no section of
// its own, or when the hosts cannot be told (no group@host list): every host
// with a section is checked on its own values, common ones included.
//
// Under all of these are cubrid.conf's own values (cubridConf), loaded before
// this file in the same stages, without host sections ([common],
// [standalone], the lines before any section).
function haNodeListProblems(sections: ConfSections, commonSection: string, mayBeReplica: boolean, cubridConf?: string | string[]): ConfTextProblem[] {
  const lastOf = (section: ConfSections[number]) => {
    const values = new Map<string, ConfEntry>();
    for (const entry of section.entries) values.set(entry.key.toLowerCase(), { ...entry, section: section.name ?? commonSection });
    return values;
  };
  const over = (...layers: Map<string, ConfEntry>[]) => layers.reduce((all, layer) => new Map([...all, ...layer]), new Map<string, ConfEntry>());
  const namedIn = (all: ConfSections, name: string | null) => over(...all.filter((s) => (s.name?.toLowerCase() ?? null) === name).map(lastOf));
  const named = (name: string) => namedIn(sections, name);
  const noSection = namedIn(sections, null);
  const cubridConfSections = cubridConf === undefined ? [] : parseConfText(cubridConf).sections;
  const inherited = new Map([...over(...['common', 'standalone', null].map((name) => namedIn(cubridConfSections, name)))]
    .map(([key, entry]) => [key, { ...entry, inherited: true as const }]));
  const base = over(inherited, named('common'), named('standalone'), noSection);
  const hosts = new Map<string, string[]>();
  for (const section of sections) {
    const name = section.name?.toLowerCase() ?? '';
    if (!name.startsWith('%') || !haConfSectionRead(name)) continue;
    const bar = name.indexOf('|');
    const host = bar > 0 ? name.slice(1, bar) : name.slice(1);
    const user = bar > 0 ? name.slice(bar + 1) : '';
    const userSections = hosts.get(host) ?? [];
    if (user && user !== '*') userSections.push(name);
    hosts.set(host, userSections);
  }
  const hostOrders = [...hosts].map(([host, userSections]) => {
    const allUsers = over(base, named(`%${host}|*`));
    return { host, orders: [allUsers, over(allUsers, noSection), ...userSections.map((name) => over(allUsers, noSection, named(name)))] };
  });
  // The hosts of ha_node_list as [common] or any host section names them.
  const listed = new Set([base, ...hostOrders.flatMap(({ orders }) => orders)]
    .flatMap((values) => haGroupHosts(values.get('ha_node_list')?.value ?? '').map((host) => host.toLowerCase())));
  const baseRead = listed.size === 0 || [...listed].some((host) => !hosts.has(host));
  const problems = baseRead ? haNodeListProblemsOf(base, mayBeReplica) : [];
  for (const { host, orders } of hostOrders) {
    const found = orders.map((values) => haNodeListProblemsOf(values, mayBeReplica, host));
    const failing = found.filter((list) => list.length > 0);
    if (failing.length === 0) continue;
    if (failing.length === orders.length) {
      problems.push(...failing[0]);
    } else {
      problems.push(...failing[0].map((problem) => ({
        ...problem, severity: 'warning' as const, params: { ...problem.params, dependsOnUser: true },
        message: `${problem.message} (depends on the user who runs cubrid heartbeat)`,
      })));
    }
  }
  return problems;
}

function haNodeListProblemsOf(values: Map<string, ConfEntry>, mayBeReplica: boolean, host?: string): ConfTextProblem[] {
  const nodeList = values.get('ha_node_list');
  if (!nodeList) return [];
  const failing = 'every cubrid heartbeat command (start, stop, status, list, reload, copylogdb, applylogdb) fails';
  const onHost = host ? ` on host ${host}` : '';
  const hostParam = host ? { host } : {};
  const hosts = haGroupHosts(nodeList.value);
  if (hosts.length === 0) {
    // cubrid.conf's own problem, on no line of this file.
    if (nodeList.inherited) return [];
    return [{
      lineNo: nodeList.lineNo, key: nodeList.key, code: 'HA_NODE_LIST_FORMAT', section: nodeList.section, params: { ...hostParam },
      message: `[${nodeList.section}] ${nodeList.key} — must be group@host[:host...]; ${failing}${onHost}.`,
    }];
  }
  const syncMode = values.get('ha_copy_sync_mode');
  if (!syncMode || syncMode.value === '' || syncMode.value.toUpperCase() === 'DEFAULT') return [];
  if (nodeList.inherited && syncMode.inherited) return [];
  // The line of this file the problem is on, and the key only cubrid.conf sets.
  const at = syncMode.inherited ? nodeList : syncMode;
  const inheritedKey = syncMode.inherited ? 'ha_copy_sync_mode' : nodeList.inherited ? 'ha_node_list' : undefined;
  const inheritedParam = inheritedKey ? { inherited: inheritedKey } : {};
  const fromCubridConf = inheritedKey ? ` (${inheritedKey} is read from cubrid.conf)` : '';
  const modes = splitConfList(syncMode.value);
  const severity = mayBeReplica ? { severity: 'warning' as const } : {};
  const onReplica = mayBeReplica ? ' (unless that host is in ha_replica_list, where it is not read)' : '';
  if (modes.length < hosts.length) {
    return [{
      lineNo: at.lineNo, key: at.key, code: 'HA_COPY_SYNC_MODE_TOO_FEW', section: at.section,
      params: { nodes: hosts.length, modes: modes.length, mayBeReplica, ...hostParam, ...inheritedParam }, ...severity,
      message: `[${at.section}] ${at.key} — ${modes.length} ha_copy_sync_mode mode(s) for the ${hosts.length} hosts of ha_node_list; ${failing}${onHost}${onReplica}${fromCubridConf}.`,
    }];
  }
  const wrong = modes.slice(0, hosts.length).find((mode) => !COPY_SYNC_MODES.includes(mode.toLowerCase()));
  if (wrong !== undefined) {
    return [{
      lineNo: at.lineNo, key: at.key, code: 'HA_COPY_SYNC_MODE_WORD', section: at.section,
      params: { value: wrong, mayBeReplica, ...hostParam, ...inheritedParam }, ...severity,
      message: `[${at.section}] ${at.key} — "${wrong}" in ha_copy_sync_mode is not async, semisync or sync; ${failing}${onHost}${onReplica}${fromCubridConf}.`,
    }];
  }
  return [];
}

// broker_config.c, on `cubrid broker start`: every broker needs its own
// BROKER_PORT and APPL_SERVER_SHM_ID, and no APPL_SERVER_SHM_ID may equal
// MASTER_SHM_ID. Values are compared as the broker parses them (port with
// strtol base 0, shared memory ids as hex).
function brokerCollisions(sections: ReturnType<typeof parseConfText>['sections'], commonSection: string): ConfTextProblem[] {
  const lastEntry = (section: (typeof sections)[number], key: string) =>
    [...section.entries].reverse().find((e) => e.key.toLowerCase() === key.toLowerCase());
  const problems: ConfTextProblem[] = [];
  const common = sections.find((s) => s.name === commonSection);
  const masterEntry = common && lastEntry(common, 'MASTER_SHM_ID');
  const masterShmId = masterEntry ? parseGuardInt({ base: 16 }, masterEntry.value) : null;
  const seenPorts = new Map<number, string>();
  const seenShmIds = new Map<number, string>();
  for (const section of sections) {
    if (!section.name?.startsWith('%')) continue;
    const port = lastEntry(section, 'BROKER_PORT');
    const portValue = port ? parseGuardInt({ base: 0 }, port.value) : null;
    if (port && portValue !== null) {
      const other = seenPorts.get(portValue);
      if (other) {
        problems.push({
          lineNo: port.lineNo, key: 'BROKER_PORT', code: 'BROKER_PORT_DUPLICATE', section: section.name,
          params: { port: portValue, otherSection: other },
          message: `[${section.name}] BROKER_PORT — ${portValue} is already used by [${other}]; the broker refuses to start with a duplicated port.`,
        });
      }
      else seenPorts.set(portValue, section.name);
    }
    const shm = lastEntry(section, 'APPL_SERVER_SHM_ID');
    const shmValue = shm ? parseGuardInt({ base: 16 }, shm.value) : null;
    if (shm && shmValue !== null) {
      const other = seenShmIds.get(shmValue);
      if (other) {
        problems.push({
          lineNo: shm.lineNo, key: 'APPL_SERVER_SHM_ID', code: 'SHM_ID_DUPLICATE', section: section.name,
          params: { otherSection: other },
          message: `[${section.name}] APPL_SERVER_SHM_ID — already used by [${other}]; the broker refuses to start with a duplicated shared memory id.`,
        });
      }
      else seenShmIds.set(shmValue, section.name);
      if (shmValue === masterShmId) {
        problems.push({
          lineNo: shm.lineNo, key: 'APPL_SERVER_SHM_ID', code: 'SHM_ID_SAME_AS_MASTER', section: section.name,
          message: `[${section.name}] APPL_SERVER_SHM_ID — same as MASTER_SHM_ID in [${commonSection}]; the broker refuses to start.`,
        });
      }
    }
  }
  return problems;
}

export function formatConfTextProblem({ lineNo, message }: ConfTextProblem): string {
  return lineNo ? `Line ${lineNo}: ${message}` : message;
}

export const isBlockingConfTextProblem = (problem: ConfTextProblem) => problem.severity !== 'warning';

// What makes the engine drop the whole file (src/base/ini_parser.c: ini_parser_load returns NULL on a line
// longer than its buffer or a line ini_parse_line cannot read), and in cubrid_broker.conf what makes the broker
// load fail (src/broker/broker_config.c: no [broker] section or MASTER_SHM_ID, a broker without BROKER_PORT or
// APPL_SERVER_SHM_ID, each read as 0) or `cubrid broker start` refuse (a port or shared memory id used twice, or
// a broker's id equal to MASTER_SHM_ID).
const UNREADABLE_CODES = new Set([
  'SYNTAX_NOT_KEY_VALUE', 'SYNTAX_LINE_TOO_LONG', 'MISSING_COMMON_SECTION', 'REQUIRED',
  'BROKER_PORT_DUPLICATE', 'SHM_ID_DUPLICATE', 'SHM_ID_SAME_AS_MASTER',
]);
// A value of these keys that is empty, not a number or 0 reads as 0 (ini_getint / ini_gethex: parse_int sets 0
// and keeps it when the text does not parse), the same as the key missing. `cubrid broker start` also refuses
// one below 1, or a port above 65535 (broker_config.c, the admin checks after the load).
// cm.conf's cm_port: CMS binds whatever atoi() gives (cm_config.cpp uReadSystemConfig), so a bad one leaves CMS,
// and this web manager's connection to the host, without its port; it could not be fixed from here then.
const REQUIRED_VALUE_KEYS = new Set(['MASTER_SHM_ID', 'BROKER_PORT', 'APPL_SERVER_SHM_ID', 'CM_PORT']);
const REQUIRED_VALUE_CODES = new Set(['EMPTY_READS_AS_ZERO', 'NOT_INT32', 'NOT_HEX_INT32', 'MIN', 'MAX']);
// cm.conf's max_sessions_per_user: CMS exits at start on anything but a whole number from 1 to 64 (cm_config.cpp
// check_max_sessions_per_user), and a value cut at 127 bytes is not one. A CMS that does not read the key gives
// CM_NOT_READ_BY_VERSION instead, which does not stop the save.
const CMS_START_KEY = 'MAX_SESSIONS_PER_USER';
const CMS_START_CODES = new Set(['NOT_INT32', 'MIN', 'MAX', 'CM_TOO_LONG']);

/**
 * A problem the engine cannot read the file past, or CMS does not start with: a save with one is refused. Every other problem (a key the
 * catalog does not know, a value the rules do not accept) may still be right for the host's engine, so it is only
 * a warning.
 */
export const isUnreadableConfTextProblem = (problem: ConfTextProblem) => {
  const code = problem.code ?? '';
  const key = String(problem.key ?? '').toUpperCase();
  return UNREADABLE_CODES.has(code)
    || (REQUIRED_VALUE_CODES.has(code) && REQUIRED_VALUE_KEYS.has(key))
    || (CMS_START_CODES.has(code) && key === CMS_START_KEY);
};

// cubrid_ha.conf: a line the engine's INI parser cannot read, or one longer than its buffer, makes ini_parser_load
// give no file at all, and on an ha_mode host every system parameter load reads cubrid_ha.conf (server start, csql,
// every utility: system_parameter.c sysprm_load_and_init_internal), so each of them fails.
const HA_CONF_UNREADABLE_CODES = new Set(['SYNTAX_NOT_KEY_VALUE', 'SYNTAX_LINE_TOO_LONG']);

/**
 * A problem a save of a `kind` file is refused for: what the engine cannot read the file past. For
 * cubrid_ha.conf only a line the INI parser cannot read; every HA problem (a key it does not read, a bad
 * ha_node_list or ha_copy_sync_mode) stays a warning.
 */
export const isRefusedOnSaveConfTextProblem = (problem: ConfTextProblem, kind: ConfFileKind) =>
  (kind === 'haconf' ? HA_CONF_UNREADABLE_CODES.has(problem.code) : isUnreadableConfTextProblem(problem));
