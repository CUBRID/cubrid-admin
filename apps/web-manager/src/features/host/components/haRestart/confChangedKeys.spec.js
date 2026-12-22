import { expect, it } from 'vitest';
import { confChangedKeys } from './confChangedKeys';

it('names the cubrid_ha.conf keys a save changed, added or removed, by section when not [common]', () => {
  const before = '[common]\nha_mode=on\nha_port_id=59901\n# ha_apply_max_mem_size=300\nha_copy_sync_mode=sync:sync\n';
  const after = '[common]\nha_mode=on\nha_port_id=59902\nha_apply_max_mem_size=500\n\n[@hadb]\nha_copy_sync_mode=async\n';
  expect(confChangedKeys({ before, after, host: 'nodeA', file: 'cubrid_ha.conf' })).toEqual([
    { host: 'nodeA', file: 'cubrid_ha.conf', key: 'ha_port_id' },
    { host: 'nodeA', file: 'cubrid_ha.conf', key: 'ha_copy_sync_mode' },
    { host: 'nodeA', file: 'cubrid_ha.conf', key: 'ha_apply_max_mem_size' },
    { host: 'nodeA', file: 'cubrid_ha.conf', key: '[@hadb] ha_copy_sync_mode' },
  ]);
  expect(confChangedKeys({ before, after: `${before}\n`, host: 'nodeA', file: 'cubrid_ha.conf' })).toEqual([]);
});

it('names the databases whose databases.txt line a save changed', () => {
  const before = '#db-name vol-path db-host log-path lob-base-path\nhadb /db/hadb nodeA:nodeB /db/hadb/log file:/db/hadb/lob\ndemodb /db/demodb localhost /db/demodb/log file:/db/demodb/lob\n';
  const after = 'hadb /db/hadb nodeA:nodeB:nodeC /db/hadb/log file:/db/hadb/lob\ndemodb   /db/demodb  localhost /db/demodb/log file:/db/demodb/lob\n';
  expect(confChangedKeys({ before, after, host: 'nodeA', file: 'databases.txt' })).toEqual([{ host: 'nodeA', file: 'databases.txt', key: 'hadb' }]);
});
