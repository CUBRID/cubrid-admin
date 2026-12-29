import {
  computeHaDbTopology,
  extractDbNamesFromHeartbeatList,
  extractDbNamesFromStartInfo,
  flattenHanodelist,
  getPerDbHaModeOffDbNames,
  isHostHaModeOnFromCubridConf,
  parseHaDbListDbNamesFromHaConf,
  parseHaPortIdFromHaConf,
  resolveCurrentNodeRole,
} from './ha-topology-utils';
import type { GetAllSysParamCmsResponse } from '@type/cms-response/get-all-sys-param-cms-response';
import type { HeartbeatListCmsResponse } from '@type/cms-response/heartbeat-list-cms-response';
import type { StartInfoCmsResponse } from '@type/cms-response/start-info-cms-response';

function mockCubridConf(lines: string[]): Pick<GetAllSysParamCmsResponse, 'conflist'> {
  return {
    conflist: [{ confdata: lines }],
  };
}

describe('ha-topology-utils', () => {
  describe('isHostHaModeOnFromCubridConf', () => {
    it('returns true when [common] ha_mode=on', () => {
      expect(
        isHostHaModeOnFromCubridConf(
          mockCubridConf(['[common]', 'ha_mode=on', '[service]', 'x=1'])
        )
      ).toBe(true);
    });

    it('is case-insensitive for on', () => {
      expect(isHostHaModeOnFromCubridConf(mockCubridConf(['[common]', 'ha_mode=ON']))).toBe(true);
    });

    it('returns false when ha_mode is off or missing', () => {
      expect(isHostHaModeOnFromCubridConf(mockCubridConf(['[common]', 'ha_mode=off']))).toBe(false);
      expect(isHostHaModeOnFromCubridConf(mockCubridConf(['[service]', 'x=1']))).toBe(false);
    });

    it('returns true for ha_mode=replica and its abbreviations (HA_MODE_REPLICA is a distinct enabled mode from "on"/HA_MODE_FAIL_BACK)', () => {
      expect(isHostHaModeOnFromCubridConf(mockCubridConf(['[common]', 'ha_mode=replica']))).toBe(true);
      expect(isHostHaModeOnFromCubridConf(mockCubridConf(['[common]', 'ha_mode=repl']))).toBe(true);
      expect(isHostHaModeOnFromCubridConf(mockCubridConf(['[common]', 'ha_mode=r']))).toBe(true);
      expect(isHostHaModeOnFromCubridConf(mockCubridConf(['[common]', 'ha_mode=2']))).toBe(true);
    });

    it('returns false for other off-equivalent keywords (no/n/0/false)', () => {
      expect(isHostHaModeOnFromCubridConf(mockCubridConf(['[common]', 'ha_mode=no']))).toBe(false);
      expect(isHostHaModeOnFromCubridConf(mockCubridConf(['[common]', 'ha_mode=n']))).toBe(false);
      expect(isHostHaModeOnFromCubridConf(mockCubridConf(['[common]', 'ha_mode=0']))).toBe(false);
      expect(isHostHaModeOnFromCubridConf(mockCubridConf(['[common]', 'ha_mode=false']))).toBe(false);
    });
  });

  describe('getPerDbHaModeOffDbNames', () => {
    it('collects dbname from [@db] sections with ha_mode=off', () => {
      const conf = mockCubridConf([
        '[common]',
        'ha_mode=on',
        '[@demodb]',
        'ha_mode=off',
        '[@other]',
        'ha_mode=on',
      ]);
      expect([...getPerDbHaModeOffDbNames(conf)]).toEqual(['demodb']);
    });

    it('takes every off keyword the engine takes, in any case', () => {
      const offValues = ['off', 'no', 'n', '0', 'false', 'OFF', 'No', 'FALSE', ' n '];
      const conf = mockCubridConf([
        '[common]',
        'ha_mode=on',
        ...offValues.flatMap((value, i) => [`[@db${i}]`, `ha_mode=${value}`]),
      ]);
      expect([...getPerDbHaModeOffDbNames(conf)]).toEqual(offValues.map((_, i) => `db${i}`));
    });

    it('does not count an empty ha_mode as off, since the engine refuses it', () => {
      expect([...getPerDbHaModeOffDbNames(mockCubridConf(['[@demodb]', 'ha_mode=']))]).toEqual([]);
    });

    it('leaves out databases whose ha_mode is on or replica', () => {
      const conf = mockCubridConf([
        '[@a]', 'ha_mode=on',
        '[@b]', 'ha_mode=yes',
        '[@c]', 'ha_mode=replica',
        '[@d]', 'ha_mode=1',
        '[@e]', 'other=off',
      ]);
      expect(getPerDbHaModeOffDbNames(conf).size).toBe(0);
    });
  });

  describe('parseHaPortIdFromHaConf', () => {
    it('reads [common] ha_port_id as a port number, and nothing when unset or not a port', () => {
      expect(parseHaPortIdFromHaConf(mockCubridConf(['[common]', 'ha_port_id=59911  # group B']))).toBe('59911');
      expect(parseHaPortIdFromHaConf(mockCubridConf(['[common]', 'ha_db_list=demodb']))).toBeUndefined();
      expect(parseHaPortIdFromHaConf(mockCubridConf(['[common]', 'ha_port_id=70000']))).toBeUndefined();
      expect(parseHaPortIdFromHaConf(mockCubridConf(['[common]', 'ha_port_id=abc']))).toBeUndefined();
      expect(parseHaPortIdFromHaConf(mockCubridConf(['[other]', 'ha_port_id=59911']))).toBeUndefined();
      expect(parseHaPortIdFromHaConf({ conflist: undefined } as never)).toBeUndefined();
    });
  });

  describe('parseHaDbListDbNamesFromHaConf', () => {
    it('parses comma-separated ha_db_list under [common]', () => {
      const conf = mockCubridConf(['[common]', 'ha_db_list=demodb, testdb', 'ha_port_id=59901']);
      expect([...parseHaDbListDbNamesFromHaConf(conf)].sort()).toEqual(['demodb', 'testdb']);
    });

    it('returns empty set when ha_db_list is missing or empty', () => {
      expect([...parseHaDbListDbNamesFromHaConf(mockCubridConf(['[common]', 'ha_port_id=1']))]).toEqual(
        []
      );
      expect([...parseHaDbListDbNamesFromHaConf(mockCubridConf(['[common]', 'ha_db_list=']))]).toEqual(
        []
      );
    });
  });

  describe('extractDbNamesFromStartInfo', () => {
    it('collects dbname from dblist', () => {
      const r: Pick<StartInfoCmsResponse, 'dblist'> = {
        dblist: [
          {
            dbs: [
              { dbname: 'a', dbdir: '/x' },
              { dbname: 'b', dbdir: '/y' },
            ],
          },
        ],
      };
      expect(extractDbNamesFromStartInfo(r)).toEqual(['a', 'b']);
    });

    it('dedupes and sorts', () => {
      const r: Pick<StartInfoCmsResponse, 'dblist'> = {
        dblist: [{ dbs: [{ dbname: 'z', dbdir: '/' }, { dbname: 'a', dbdir: '/' }] }],
      };
      expect(extractDbNamesFromStartInfo(r)).toEqual(['a', 'z']);
    });
  });

  describe('extractDbNamesFromHeartbeatList', () => {
    it('collects from dbmode, dbprocinfo, applylogdb, copylogdb', () => {
      const r: Pick<HeartbeatListCmsResponse, 'hadbinfolist'> = {
        hadbinfolist: [
          {
            server: [
              {
                dbmode: [{ dbname: 'm1', server_mode: 'x', server_msg: '' }],
                dbprocinfo: [{ dbname: 'p1', pid: '1', state: 'x' }],
                applylogdb: [
                  {
                    element: [
                      { dbname: 'a1', hostname: 'h', logpath: '/', pid: '1', state: 's' },
                    ],
                  },
                ],
                copylogdb: [
                  {
                    element: [
                      {
                        dbname: 'c1',
                        hostname: 'h',
                        logpath: '/',
                        mode: 'm',
                        pid: '1',
                        state: 's',
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };
      expect(extractDbNamesFromHeartbeatList(r)).toEqual(['a1', 'c1', 'm1', 'p1']);
    });

    it('returns empty when hadbinfolist missing', () => {
      expect(extractDbNamesFromHeartbeatList({})).toEqual([]);
    });
  });

  describe('computeHaDbTopology', () => {
    it('marks effectiveHaDb when host HA + in both lists and not conf off', () => {
      expect(
        computeHaDbTopology({
          hostHaEnabled: true,
          startInfoNames: ['a', 'b'],
          heartbeatNames: ['a'],
          confHaModeOffNames: [],
        })
      ).toEqual([
        {
          dbname: 'a',
          inStartInfo: true,
          inHeartbeat: true,
          confHaModeOff: false,
          effectiveHaDb: true,
        },
        {
          dbname: 'b',
          inStartInfo: true,
          inHeartbeat: false,
          confHaModeOff: false,
          effectiveHaDb: false,
        },
      ]);
    });

    it('conf ha_mode=off disables effectiveHaDb even when in both sets', () => {
      expect(
        computeHaDbTopology({
          hostHaEnabled: true,
          startInfoNames: ['a'],
          heartbeatNames: ['a'],
          confHaModeOffNames: ['a'],
        })
      ).toEqual([
        {
          dbname: 'a',
          inStartInfo: true,
          inHeartbeat: true,
          confHaModeOff: true,
          effectiveHaDb: false,
        },
      ]);
    });

    it('hostHaEnabled false forces effectiveHaDb false', () => {
      expect(
        computeHaDbTopology({
          hostHaEnabled: false,
          startInfoNames: ['a'],
          heartbeatNames: ['a'],
          confHaModeOffNames: [],
        })[0].effectiveHaDb
      ).toBe(false);
    });
  });

  describe('flattenHanodelist / resolveCurrentNodeRole', () => {
    it('flattens hanodelist blocks', () => {
      const flat = flattenHanodelist([
        {
          node: [
            { hostname: 'a', ip: '1', priority: '1', state: 'master' },
            { hostname: 'b', ip: '2', priority: '2', state: 'slave' },
          ],
        },
      ]);
      expect(flat).toEqual([
        { hostname: 'a', ip: '1', priority: '1', state: 'master' },
        { hostname: 'b', ip: '2', priority: '2', state: 'slave' },
      ]);
    });

    it('resolves role from matching hostname', () => {
      const nodes = [{ hostname: 'n1', ip: '', priority: '', state: 'replica' }];
      expect(resolveCurrentNodeRole('n1', 'ignored', nodes)).toBe('replica');
      expect(resolveCurrentNodeRole(undefined, 'slave', [])).toBe('slave');
    });
  });
});
