import { expect, it } from 'vitest';
import { confChangedKeys, engineValue } from './confChangedKeys';

it('names the cubrid_ha.conf keys a save changed, added or removed, by section when not [common]', () => {
  const before = '[common]\nha_mode=on\nha_port_id=59901\n# ha_apply_max_mem_size=300\nha_copy_sync_mode=sync:sync\n';
  const after = '[common]\nha_mode=on\nha_port_id=59902\nha_apply_max_mem_size=500\n\n[@hadb]\nha_copy_sync_mode=async\n';
  expect(confChangedKeys({ before, after })).toEqual(['ha_port_id', 'ha_copy_sync_mode', 'ha_apply_max_mem_size', '[@hadb] ha_copy_sync_mode']);
  expect(confChangedKeys({ before, after: `${before}\n` })).toEqual([]);
});

it('reads a value as the engine does: a comment or quotes alone change nothing', () => {
  expect(engineValue(' 59901 # note')).toBe('59901');
  expect(engineValue('59901;note')).toBe('59901');
  expect(engineValue('"nodeA:nodeB" # x')).toBe('nodeA:nodeB');
  expect(engineValue("'cubrid@nodeA' ;x")).toBe('cubrid@nodeA');
  expect(engineValue('""')).toBe('');
  expect(engineValue('# only a comment')).toBe('');
  const before = '[common]\nha_port_id=59901\nha_node_list=cubrid@nodeA:nodeB\n';
  const after = '[common]\nha_port_id=59901 # the group port\nha_node_list="cubrid@nodeA:nodeB"\n';
  expect(confChangedKeys({ before, after })).toEqual([]);
  expect(confChangedKeys({ before, after: '[common]\nha_port_id=59902 # moved\nha_node_list=cubrid@nodeA:nodeB\n' }))
    .toEqual(['ha_port_id']);
});
