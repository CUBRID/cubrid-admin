import { HA_MASTER_START_KEYS, HA_NOT_WHILE_RUNNING_KEYS, haKeyTakesEffect } from '@api-interfaces';
import { confChangedKeys } from '../host/components/haRestart/confChangedKeys';

const bareKey = (key) => key.replace(/^\[[^\]]*\]\s*/, '');

/**
 * The HA settings a save changed, by how they take effect (haKeyTakesEffect),
 * for the notice after the save; null when none. cubrid_ha.conf: every key.
 * cubrid.conf of an HA host: its HA keys (ha_*) and the cub_master ones
 * (use_user_hosts).
 */
export function haSaveChanges(confname, before, after, { isHa = false } = {}) {
  if (confname !== 'haconf' && !(confname === 'cubridconf' && isHa)) return null;
  const changed = [...new Set(confChangedKeys({ before, after, file: confname }).map((k) => bareKey(k.key)))];
  const keys = confname === 'haconf' ? changed : changed.filter((k) => k.startsWith('ha_') || HA_MASTER_START_KEYS.includes(k));
  if (keys.length === 0) return null;
  const out = { group: [], groupOnly: [], node: [], notWhileRunning: [], syncMode: false };
  for (const key of keys) {
    // A key not to be changed while the group runs is named only as that (no restart makes it right).
    if (HA_NOT_WHILE_RUNNING_KEYS.includes(key)) out.notWhileRunning.push(key);
    if (!HA_NOT_WHILE_RUNNING_KEYS.includes(key) || haKeyTakesEffect(key) === 'group') out[haKeyTakesEffect(key)].push(key);
    if (key === 'ha_copy_sync_mode') out.syncMode = true;
  }
  return out;
}
