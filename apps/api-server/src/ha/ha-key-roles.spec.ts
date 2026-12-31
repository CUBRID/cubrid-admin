import { ENGINE_PARAM_CATALOG } from '@api-interfaces/param-schema/engine-catalog/engine-param-catalog.generated';
import { HA_COMMON_KEYS, HA_MASTER_START_KEYS, HA_NOT_WHILE_RUNNING_KEYS, HA_PER_NODE_KEYS, HA_RELOAD_KEYS, haKeySameOnEveryNode, haKeyTakesEffect } from '@api-interfaces';

describe('HA key roles', () => {
  it('names only keys the newest engine knows', () => {
    const newest = ENGINE_PARAM_CATALOG.versions[ENGINE_PARAM_CATALOG.versions.length - 1];
    const known = new Set(newest.db.map((p) => p.key.toLowerCase()));
    for (const key of [...HA_RELOAD_KEYS, ...HA_COMMON_KEYS, ...HA_MASTER_START_KEYS, ...HA_NOT_WHILE_RUNNING_KEYS, ...HA_PER_NODE_KEYS]) {
      expect({ key, known: known.has(key) }).toEqual({ key, known: true });
    }
  });

  it('says how a key takes effect', () => {
    expect(haKeyTakesEffect('ha_port_id')).toBe('group');
    expect(haKeyTakesEffect('HA_NODE_LIST')).toBe('reload');
    expect(haKeyTakesEffect('ha_ping_hosts')).toBe('reload');
    expect(haKeyTakesEffect('ha_db_list')).toBe('group');
    expect(haKeyTakesEffect('ha_failover_wait_time_in_msecs')).toBe('groupOnly');
    expect(haKeyTakesEffect('use_user_hosts')).toBe('groupOnly');
    expect(haKeyTakesEffect('ha_copy_sync_mode')).toBe('node');
    expect(haKeyTakesEffect('ha_apply_max_mem_size')).toBe('node');
  });

  it('says which HA parameters must be the same on every node', () => {
    for (const key of ['ha_node_list', 'HA_PORT_ID', 'ha_ping_timeout', 'ha_apply_max_mem_size']) expect(haKeySameOnEveryNode(key)).toBe(true);
    for (const key of [...HA_PER_NODE_KEYS, 'use_user_hosts']) expect(haKeySameOnEveryNode(key)).toBe(false);
  });
});
