import { describe, expect, it } from 'vitest';
import { EditorState, Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { StringStream } from '@codemirror/language';
import { acceptCompletion, autocompletion, completionStatus, startCompletion } from '@codemirror/autocomplete';
import { getCM } from '../../../constants/useCM';
import { confContextAt, confKeyAt } from './confContext';
import { confParams, confSectionNames, describeGuard, paramHintDom, paramHintLines } from './confParams';
import { confDiagnostics } from './confLint';
import { confCompletionSource } from './confComplete';
import { confLanguage, databasesLanguage } from './confLanguage';

const KO = getCM('ko');
const EN = getCM('en');
const doc = (text) => Text.of(text.split('\n'));

// The shape getEnv sends (paramSchemas), cut down to a few keys.
const schemas = {
  database: [
    { key: 'cubrid_port_id', category: 'common', guard: { kind: 'int', min: 1, max: 65535 }, default: '1523', scope: 'BOTH' },
    { key: 'data_buffer_size', category: 'buffer', guard: { kind: 'size', min: 16777216 }, default: '512M' },
  ],
  broker: [
    { key: 'MASTER_SHM_ID', category: 'common', guard: { kind: 'int', min: 1, base: 16 }, default: '', commonOnly: true },
    { key: 'SQL_LOG', category: 'general', guard: { kind: 'enum', options: ['ON', 'OFF', 'ERROR', 'NOTICE', 'TIMEOUT'] }, default: 'ON' },
  ],
  cm: [{ key: 'cm_port', category: 'general', guard: { kind: 'int', min: 1024, max: 65535 }, default: '8001' }],
  knownKeys: {
    strict: true,
    catalogVersion: '11.4.5',
    database: ['cubrid_port_id', 'data_buffer_size', 'log_buffer_size', 'service::server', 'service::service'],
    broker: ['master_shm_id', 'sql_log', 'broker_port'],
    databaseGuards: { log_buffer_size: { kind: 'size' } },
    databaseScopes: { cubrid_port_id: 'BOTH', log_buffer_size: 'SERVER' },
    databaseDeprecated: [],
    brokerGuards: { BROKER_PORT: { kind: 'int', min: 1024, max: 65535 } },
  },
};

describe('confContextAt', () => {
  const text = '# conf\n[common]\ncubrid_po\n[service]\nserver=de';
  it('knows the section and whether the cursor is on a key, a value or a heading', () => {
    expect(confContextAt(doc(text), text.indexOf('cubrid_po') + 9)).toMatchObject({ section: 'common', place: 'key', text: 'cubrid_po' });
    expect(confContextAt(doc(text), text.length)).toMatchObject({ section: 'service', place: 'value', key: 'server', text: 'de' });
    expect(confContextAt(doc('[comm'), 5)).toMatchObject({ section: null, place: 'heading', text: 'comm' });
    expect(confContextAt(doc(text), 3)).toMatchObject({ place: 'comment' });
  });

  it('finds the key under the pointer', () => {
    const t = '  SQL_LOG = ON';
    expect(confKeyAt(doc(t), 4)).toEqual({ key: 'SQL_LOG', from: 2, to: 9 });
    expect(confKeyAt(doc(t), 13)).toBeNull();
    expect(confKeyAt(doc('# SQL_LOG=ON'), 3)).toBeNull();
  });
});

describe('confParams', () => {
  it('keeps each file to its own keys, in that file\'s case', () => {
    const names = (kind, section) => confParams(kind, schemas).forSection(section).map((p) => p.name);
    expect(names('cubridconf', 'common')).toEqual(['cubrid_port_id', 'data_buffer_size', 'log_buffer_size']);
    expect(names('cubridconf', 'service')).toEqual(['server', 'service']);
    expect(names('brokerconf', 'broker')).toEqual(['MASTER_SHM_ID', 'SQL_LOG', 'BROKER_PORT']);
    expect(names('brokerconf', '%query_editor')).toEqual(['SQL_LOG', 'BROKER_PORT']);
    expect(names('cmconf', null)).toEqual(['cm_port']);
  });

  it('gives cubrid_ha.conf only the HA keys of cubrid.conf and the sections the engine reads there, and databases.txt none', () => {
    const names = (kind, section, s = schemas) => confParams(kind, s).forSection(section).map((p) => p.name);
    // Without the HA key list (an older payload): every cubrid.conf key, but no [service] ones.
    expect(names('haconf', 'common')).toEqual(names('cubridconf', 'common'));
    const withHa = { ...schemas, knownKeys: { ...schemas.knownKeys, databaseHa: ['cubrid_port_id'] } };
    expect(names('haconf', 'common', withHa)).toEqual(['cubrid_port_id']);
    expect(names('haconf', '%hamaster|*', withHa)).toEqual(['cubrid_port_id']);
    expect(confSectionNames('haconf')).toEqual(['common', 'standalone', '%']);
    expect(names('databases', null)).toEqual([]);
    expect(confParams('databases', schemas).get('cm_port')).toBeUndefined();
    expect(confSectionNames('databases')).toEqual([]);
  });

  it('looks names up without regard to case, as the engine and CMS do', () => {
    expect(confParams('brokerconf', schemas).get('sql_log').guard.kind).toBe('enum');
    expect(confParams('cubridconf', schemas).get('CUBRID_PORT_ID').default).toBe('1523');
    expect(confParams('cubridconf', schemas).get('server', 'service')).toMatchObject({ name: 'server', place: 'service' });
    expect(confParams('cubridconf', schemas).get('cm_port')).toBeUndefined();
  });

  it('describes a parameter for its hint', () => {
    const port = confParams('cubridconf', schemas).get('cubrid_port_id');
    expect(paramHintLines(KO, port)).toEqual(['정수, 1 ~ 65535', '기본값: 1523', '적용 대상: BOTH']);
    expect(paramHintLines(EN, confParams('brokerconf', schemas).get('MASTER_SHM_ID'))).toEqual(['Hexadecimal integer, at least 1', 'Only in the [broker] section']);
    expect(describeGuard(KO, { kind: 'size', min: 16777216 })).toBe('크기(K·M·G·T, 단위가 없으면 바이트), 16M 이상');
    expect(describeGuard(KO, { kind: 'brokerTime', minSec: 0 })).toBe('시간(ms·s·min·h, 단위가 없으면 초), 0s 이상');
    // A limit that no unit divides: rounded in the largest unit, exact bytes after it.
    expect(describeGuard(KO, { kind: 'size', min: 2080769, max: 35184372072448 }))
      .toBe('크기(K·M·G·T, 단위가 없으면 바이트), 약 1.98M(2,080,769) ~ 약 32T(34,359,738,352K)');
    expect(describeGuard(EN, { kind: 'size', min: 2080769 })).toBe('Size (K/M/G/T; bytes without a unit), at least about 1.98M (2,080,769)');
    expect(describeGuard(KO, { kind: 'brokerSize', defaultUnit: 'K', minKb: 0, maxKb: 2097152 })).toBe('크기(B·K·KB·M·MB·G·GB, 단위가 없으면 KB), 0 ~ 2G');
  });

  it('builds the hint as a DOM node, which CodeMirror needs for the hover and the completion panel', () => {
    const port = confParams('cubridconf', schemas).get('cubrid_port_id');
    const hover = paramHintDom(KO, port, true);
    expect(hover).toBeInstanceOf(HTMLElement);
    expect(hover.querySelector('b').textContent).toBe('cubrid_port_id');
    expect([...hover.querySelectorAll('div')].map((d) => d.textContent)).toEqual(['정수, 1 ~ 65535', '기본값: 1523', '적용 대상: BOTH']);
    expect(paramHintDom(KO, port, false).querySelector('b')).toBeNull();
    expect(paramHintDom(KO, { name: 'x' }, false)).toBeNull();
  });
});

describe('confDiagnostics', () => {
  it('underlines each problem as a warning, on its key, in the UI language', () => {
    // A key twice: the engine uses the last one, so only that one's value is checked.
    const text = '[common]\ncubrid_port_id=1523\nno_such_param=1\ncubrid_port_id=99999';
    const marks = confDiagnostics(KO, doc(text), 'cubridconf', schemas);
    const where = (m) => [doc(text).lineAt(m.from).number, text.slice(m.from, m.to), m.severity];
    expect(marks.map(where)).toEqual(expect.arrayContaining([
      [2, 'cubrid_port_id', 'warning'],
      [3, 'no_such_param', 'warning'],
      [4, 'cubrid_port_id', 'warning'],
    ]));
    // On the line already, so without the "N번째 줄: " prefix of the save dialog.
    expect(marks.every((m) => !/^\d+번째 줄: /.test(m.message))).toBe(true);
  });

  it('checks cubrid_ha.conf as cubrid.conf, and never marks databases.txt', () => {
    const marks = (kind, text) => confDiagnostics(KO, doc(text), kind, schemas).map((m) => [doc(text).lineAt(m.from).number, m.severity]);
    expect(marks('haconf', '[common]\nno_such_param=1')).toEqual([[2, 'warning']]);
    // A known key that is not an HA key: the engine skips it there, so only a warning, value unchecked.
    const withHa = { ...schemas, knownKeys: { ...schemas.knownKeys, databaseHa: ['log_buffer_size'] } };
    expect(confDiagnostics(KO, doc('[common]\ncubrid_port_id=99999'), 'haconf', withHa).map((m) => [m.severity, m.message]))
      .toEqual([['warning', expect.stringContaining('cubrid.conf에 설정하세요')]]);
    expect(confDiagnostics(KO, doc('[service]\nservice=server'), 'haconf', withHa).map((m) => m.severity)).toEqual(['warning']);
    // Fewer copy sync modes than hosts: heartbeat would fail; the editor cannot read cubrid.conf's
    // ha_replica_list, so it only warns (the server decides on save), in Korean.
    const ha = { ...schemas, knownKeys: { ...schemas.knownKeys, database: [...schemas.knownKeys.database, 'ha_node_list', 'ha_copy_sync_mode'] } };
    expect(confDiagnostics(KO, doc('[common]\nha_node_list=g@a:b:c\nha_copy_sync_mode=sync:sync'), 'haconf', ha).map((m) => [m.severity, m.message]))
      .toEqual([['warning', expect.stringContaining('호스트는 3개인데 모드는 2개')]]);
    // A host section: the message names the host whose values fail.
    expect(confDiagnostics(KO, doc('[common]\nha_node_list=g@a:b:c\n[%a|*]\nha_copy_sync_mode=sync'), 'haconf', ha).map((m) => m.message))
      .toEqual([expect.stringContaining('a 호스트에서 cubrid heartbeat 명령')]);
    // [%a] or [%b|] (no "|", or nothing after it) is never read: each line is said to have no effect,
    // and the hosts read [common]'s value, so its problem stays.
    const unread = '[common]\nha_node_list=g@a:b\nha_copy_sync_mode=sync\n[%a]\nha_copy_sync_mode=sync:sync\n[%b|]\nha_copy_sync_mode=sync:sync';
    expect(confDiagnostics(KO, doc(unread), 'haconf', ha).map((m) => [doc(unread).lineAt(m.from).number, m.severity, m.message])).toEqual([
      [3, 'warning', expect.stringContaining('호스트는 2개인데 모드는 1개')],
      [5, 'warning', expect.stringContaining('[%a] 구역을 읽지 않으므로')],
      [7, 'warning', expect.stringContaining('[%b|] 구역을 읽지 않으므로')],
    ]);
    expect(confDiagnostics(KO, doc('hadb\t/d/hadb\ta:b\t/d/hadb\tfile:/d/hadb/lob\nnot = a key'), 'databases', schemas)).toEqual([]);
  });

  it('ends each sentence of the Korean HA list messages, also with the replica and user notes', () => {
    const say = (code, params) => KO.confProblems[code](params);
    expect(say('HA_NODE_LIST_FORMAT', {})).toMatch(/실패합니다\.$/);
    expect(say('HA_NODE_LIST_FORMAT', { dependsOnUser: true })).toMatch(/실패합니다\. cubrid heartbeat을 실행하는 계정에 따라 다를 수 있습니다\.$/);
    expect(say('HA_COPY_SYNC_MODE_TOO_FEW', { nodes: 3, modes: 2 })).toMatch(/실패합니다\.$/);
    expect(say('HA_COPY_SYNC_MODE_WORD', { value: 'x', mayBeReplica: true, dependsOnUser: true }))
      .toMatch(/읽지 않음\)\. cubrid heartbeat을 실행하는 계정에 따라 다를 수 있습니다\.$/);
  });

  it('marks nothing before the host schema is read', () => {
    expect(confDiagnostics(KO, doc('[common]\nno_such=1'), 'cubridconf', undefined)).toEqual([]);
  });
});

describe('confDiagnostics — what stops the save', () => {
  it('underlines what the engine cannot read (the save is refused) as an error', () => {
    const text = '[common]\nmax_clients 100\nno_such_param=1';
    const marks = confDiagnostics(KO, doc(text), 'cubridconf', schemas);
    expect(marks.map((m) => [doc(text).lineAt(m.from).number, m.severity])).toEqual(expect.arrayContaining([[2, 'error'], [3, 'warning']]));
  });

  it('underlines it in cubrid_ha.conf as an error too (that save is refused), its other problems as warnings', () => {
    const text = '[common]\nha_port_id 59901\nno_such_param=1';
    const marks = confDiagnostics(KO, doc(text), 'haconf', schemas);
    expect(marks.map((m) => [doc(text).lineAt(m.from).number, m.severity])).toEqual([[2, 'error'], [3, 'warning']]);
  });
});

// Completion is off in the editor (EDITOR_ASSIST); here it is turned on directly.
describe('confCompletionSource', () => {
  const completionSchemas = {
    database: [
      { key: 'cubrid_port_id', category: 'common', guard: { kind: 'int', min: 1, max: 65535 }, default: '1523', scope: 'BOTH' },
      { key: 'max_clients', category: 'connection', guard: { kind: 'int', min: 10, max: 10000 }, default: '100', scope: 'SERVER' },
      { key: 'auto_restart_server', category: 'general', guard: { kind: 'boolean' }, default: 'yes', scope: 'SERVER' },
    ],
    broker: [],
    cm: [],
    knownKeys: { strict: true, catalogVersion: '11.4.5', database: ['cubrid_port_id', 'max_clients', 'auto_restart_server'], broker: [], databaseGuards: {}, databaseScopes: {}, databaseDeprecated: [] },
  };
  const source = confCompletionSource(() => ({ CM: EN, kind: 'cubridconf', paramSchemas: completionSchemas }));

  // Puts the cursor at `|`, opens the list as Ctrl+Space does, takes the first entry, returns the text.
  async function complete(withCursor) {
    const cursor = withCursor.indexOf('|');
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: withCursor.replace('|', ''),
        selection: { anchor: cursor },
        extensions: [confLanguage, autocompletion({ override: [source], interactionDelay: 0 })],
      }),
    });
    try {
      startCompletion(view);
      for (let i = 0; i < 50 && completionStatus(view.state) !== 'active'; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(completionStatus(view.state)).toBe('active');
      expect(acceptCompletion(view)).toBe(true);
      return view.state.doc.toString();
    } finally {
      view.destroy();
      parent.remove();
    }
  }

  it('replaces the whole value, also the part after the cursor', async () => {
    expect(await complete('[common]\nauto_restart_server=ye|s\n')).toBe('[common]\nauto_restart_server=yes\n');
  });

  it('puts only the name before an = that is already there', async () => {
    expect(await complete('[common]\ncubrid_po|=1523\n')).toBe('[common]\ncubrid_port_id=1523\n');
    expect(await complete('[common]\nmax_cli|=100\n')).toBe('[common]\nmax_clients=100\n');
    expect(await complete('[common]\nmax_cli| = 100\n')).toBe('[common]\nmax_clients = 100\n');
  });

  it('replaces the rest of a key name after the cursor', async () => {
    expect(await complete('[common]\nmax_cli|nt=100\n')).toBe('[common]\nmax_clients=100\n');
    expect(await complete('[common]\nmax_cli|nt\n')).toBe('[common]\nmax_clients=\n');
  });

  it('adds = after a new key, and replaces the whole section name', async () => {
    expect(await complete('[common]\nmax_cli|\n')).toBe('[common]\nmax_clients=\n');
    expect(await complete('[com|mon]\n')).toBe('[common]\n');
  });
});

describe('databasesLanguage', () => {
  it('colors a comment, the database name as a key and the other fields as values', () => {
    const tokens = (line) => {
      const out = [];
      const stream = new StringStream(line, 4, 2);
      const state = databasesLanguage.streamParser.startState?.(2);
      while (!stream.eol()) {
        const style = databasesLanguage.streamParser.token(stream, state);
        if (style) out.push([stream.current(), style]);
        stream.start = stream.pos;
      }
      return out;
    };
    expect(tokens('#db-name vol-path')).toEqual([['#db-name vol-path', 'comment']]);
    expect(tokens('hadb\t/d/hadb\thamaster:haslave')).toEqual([
      ['hadb', 'propertyName'], ['/d/hadb', 'string'], ['hamaster:haslave', 'string'],
    ]);
  });
});
