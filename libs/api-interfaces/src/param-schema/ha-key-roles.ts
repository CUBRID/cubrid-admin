// How a change to an HA setting takes effect, for the notice after a save.
// A restart of one node (CMS ha_stop/ha_start without dbname) turns heartbeat
// off and on; cub_master keeps running.

/** The same on every node of the HA group, and taken by a restart of the whole group. */
export const HA_COMMON_KEYS: readonly string[] = ['ha_port_id', 'ha_db_list'];

/**
 * RELOADABLE keys that `cubrid heartbeat reload` applies on the node it runs on
 * (hb_reload_config: the node and replica lists and the ping hosts; the disk
 * check reads its interval each time).
 */
export const HA_RELOAD_KEYS: readonly string[] = [
  'ha_node_list',
  'ha_replica_list',
  'ha_ping_hosts',
  'ha_tcp_ping_hosts',
  'ha_ping_timeout',
  'ha_check_disk_failure_interval',
];

/**
 * Read by cub_master only when it starts (not RELOADABLE): a restart of one
 * node (heartbeat off and on) keeps the old value, a restart of the whole
 * group (which stops cub_master on every node) takes it.
 */
export const HA_MASTER_START_KEYS: readonly string[] = [
  'ha_port_id',
  'ha_failover_wait_time_in_msecs',
  'ha_heartbeat_interval_in_msecs',
  'ha_calc_score_interval_in_msecs',
  'ha_max_heartbeat_gap',
  'ha_init_timer_in_msec',
  'ha_changemode_interval_in_msecs',
  'ha_process_start_confirm_interval_in_msecs',
  'ha_process_dereg_confirm_interval_in_msecs',
  'ha_max_process_start_confirm',
  'ha_max_process_dereg_confirm',
  'ha_unacceptable_proc_restart_timediff',
  'use_user_hosts',
];

/**
 * HA parameters that may differ by node; the other HA parameters must be the
 * same on every node (CUBRID manual, HA, system parameters). Of ha_mode, only
 * a replica's may differ.
 */
export const HA_PER_NODE_KEYS: readonly string[] = ['ha_mode', 'ha_copy_sync_mode', 'ha_ping_hosts', 'ha_tcp_ping_hosts'];

/** Whether an HA parameter must be the same on every node of the group. */
export function haKeySameOnEveryNode(key: string): boolean {
  const k = key.trim().toLowerCase();
  return k.startsWith('ha_') && !HA_PER_NODE_KEYS.includes(k);
}

/** Not to be changed while the group runs: a restart does not carry the change through. */
export const HA_NOT_WHILE_RUNNING_KEYS: readonly string[] = ['ha_mode', 'ha_db_list', 'ha_copy_log_base'];

export type HaKeyTakesEffect = 'reload' | 'group' | 'groupOnly' | 'node';

/**
 * How a changed key takes effect: `reload` cubrid heartbeat reload on each
 * node, `group` a common key (the same on every node, then the whole group restarts), `groupOnly` a key only
 * cub_master reads (only the whole group restart takes it), `node` any other
 * key (a restart of this node or of the group).
 */
export function haKeyTakesEffect(key: string): HaKeyTakesEffect {
  const k = key.trim().toLowerCase();
  if (HA_RELOAD_KEYS.includes(k)) return 'reload';
  if (HA_COMMON_KEYS.includes(k)) return 'group';
  if (HA_MASTER_START_KEYS.includes(k)) return 'groupOnly';
  return 'node';
}
