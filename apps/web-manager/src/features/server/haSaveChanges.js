import { HA_MASTER_START_KEYS, HA_NOT_WHILE_RUNNING_KEYS, haConfSectionRead, haKeyTakesEffect } from '@api-interfaces';
import { confChangedKeys } from './confChangedKeys';

/**
 * The HA settings a save changed, by how they take effect (haKeyTakesEffect),
 * for the notice after the save; null when none. cubrid_ha.conf: the keys the
 * engine reads there (its sections, and `haKeys`, the host's HA keys, when known).
 * cubrid.conf of an HA host: its HA keys (ha_*) and the cub_master ones
 * (use_user_hosts).
 */
export function haSaveChanges(confname, before, after, { isHa = false, haKeys } = {}) {
  if (confname !== 'haconf' && !(confname === 'cubridconf' && isHa)) return null;
  const read = confname === 'haconf'
    ? ({ section, key }) => haConfSectionRead(section) && (!haKeys || haKeys.includes(key))
    : ({ key }) => key.startsWith('ha_') || HA_MASTER_START_KEYS.includes(key);
  const keys = [...new Set(confChangedKeys({ before, after }).filter(read).map(({ key }) => key))];
  if (keys.length === 0) return null;
  const out = { reload: [], group: [], groupOnly: [], node: [], notWhileRunning: [], syncMode: false };
  for (const key of keys) {
    // A key not to be changed while the group runs is named only as that (no restart makes it right).
    if (HA_NOT_WHILE_RUNNING_KEYS.includes(key)) out.notWhileRunning.push(key);
    if (!HA_NOT_WHILE_RUNNING_KEYS.includes(key) || haKeyTakesEffect(key) === 'group') out[haKeyTakesEffect(key)].push(key);
    if (key === 'ha_copy_sync_mode') out.syncMode = true;
  }
  return out;
}
