import apiClient from '../../api/apiClient';

// POC (HA applyinfo): the browser's wait for one reading of every pair (the server's is 330 s).
export const HA_APPLYINFO_TIMEOUT_MS = 340_000;

/**
 * Monitoring API for server resource and broker status
 */
export const monitoringApi = {
  /**
   * Get host statistics (raw counters)
   * @param {string} hostUid
   * @returns {Promise<any>}
   */
  getHostStat: (hostUid) => 
    apiClient.get(`/${hostUid}/resource-monitoring/get-host-stat`),

  /**
   * Get disk usage (CMS getsysdiskinfo): `disk_info: [{ name, total_size, free_size }]`
   * @param {string} hostUid
   * @returns {Promise<any>}
   */
  getSysDiskInfo: (hostUid) =>
    apiClient.get(`/${hostUid}/resource-monitoring/get-sys-disk-info`),

  /**
   * Get broker list (includes TPS/QPS)
   * @param {string} hostUid
   * @returns {Promise<any>}
   */
  getBrokerList: (hostUid) => 
    apiClient.get(`/${hostUid}/broker/list`),

  /**
   * Get HA heartbeat list
   * @param {string} hostUid
   * @returns {Promise<any>}
   */
  getHaHeartbeatList: (hostUid, { nodesOnly = false } = {}) =>
    // 'n' skips CMS's `cubrid changemode` run per database: nodes only, no hadbinfolist.
    apiClient.post(`/${hostUid}/ha/heartbeat-list`, { dbmodeall: nodesOnly ? 'n' : 'y' }),
  // POC (HA applyinfo): copy and apply state of the HA databases logged in to, against every peer. CMS takes up to
  // 300 s for all the pairs and the server waits 330 s for it: this waits a little longer still.
  // `signal`: ends the wait in the browser (the reading started again with other databases, or the section closed).
  haApplyInfoAll: (hostUid, { dbNames, includeReplicaPeers = false }, { signal } = {}) =>
    apiClient.post(`/${hostUid}/ha/applyinfo/all`, { dbNames, includeReplicaPeers }, { timeout: HA_APPLYINFO_TIMEOUT_MS, ...(signal ? { signal } : {}) }),
};

export default monitoringApi;
