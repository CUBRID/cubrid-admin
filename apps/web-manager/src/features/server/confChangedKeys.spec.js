import { expect, it } from 'vitest';
import { confChangedKeys } from './confChangedKeys';

const names = (texts) => confChangedKeys(texts).map(({ section, key }) => (section === 'common' ? key : `[${section}] ${key}`));

it('names the cubrid_ha.conf keys a save changed, added or removed, by section when not [common]', () => {
  const before = '[common]\nha_mode=on\nha_port_id=59901\n# ha_apply_max_mem_size=300\nha_copy_sync_mode=sync:sync\n';
  const after = '[common]\nha_mode=on\nha_port_id=59902\nha_apply_max_mem_size=500\n\n[@hadb]\nha_copy_sync_mode=async\n';
  expect(names({ before, after })).toEqual(['ha_port_id', 'ha_copy_sync_mode', 'ha_apply_max_mem_size', '[@hadb] ha_copy_sync_mode']);
  expect(names({ before, after: `${before}\n` })).toEqual([]);
});

it('reads a value as the engine does: a comment or quotes alone change nothing', () => {
  const before = '[common]\nha_port_id=59901\nha_node_list=cubrid@nodeA:nodeB\n';
  const after = '[common]\nha_port_id=59901 # the group port\nha_node_list="cubrid@nodeA:nodeB"\n';
  expect(names({ before, after })).toEqual([]);
  expect(names({ before, after: '[common]\nha_port_id=59902 # moved\nha_node_list=cubrid@nodeA:nodeB\n' })).toEqual(['ha_port_id']);
});

it('reads a value continued on the next line: a change there is a change of its key', () => {
  const before = '[common]\nha_node_list=g@a:\\\nb\nha_port_id=59901';
  expect(names({ before, after: before.replace('\nb\n', '\nc\n') })).toEqual(['ha_node_list']);
  expect(names({ before, after: '[common]\nha_node_list=g@a:b\nha_port_id=59901' })).toEqual([]);
});

it('takes a line before any section over the one in [common]', () => {
  const before = 'ha_port_id=59901\n[common]\nha_port_id=59902';
  expect(names({ before, after: 'ha_port_id=59901\n[common]\nha_port_id=59903' })).toEqual([]);
  expect(names({ before, after: 'ha_port_id=59904\n[common]\nha_port_id=59902' })).toEqual(['ha_port_id']);
});
