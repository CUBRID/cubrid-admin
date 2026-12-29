import apiClient from '../../api/apiClient';

// An HA job's start answers once CMS logged in to every node, about 107 s at most. The API server follows it for up to
// 140 s and a request for its uuid: this waits longer than that, so that its answer is the one shown.
const HA_START_TIMEOUT_MS = 3 * 60 * 1000;

export const hostApi = {
  // POC (HA node add, run on the master or a single server): passwords go only into these requests.
  // The checks of an HA node add, each a job read through haAddNodesStatus (its `check`).
  haAddNodesCheckServer: (hostUid, body) => apiClient.post(`/${hostUid}/ha/add-nodes/check-server`, body, { timeout: HA_START_TIMEOUT_MS }),
  haAddNodesCheckNode: (hostUid, body) => apiClient.post(`/${hostUid}/ha/add-nodes/check-node`, body, { timeout: HA_START_TIMEOUT_MS }),
  haAddNodesCheckOptions: (hostUid, body) => apiClient.post(`/${hostUid}/ha/add-nodes/check-options`, body, { timeout: HA_START_TIMEOUT_MS }),
  haAddNodesStart: (hostUid, body) => apiClient.post(`/${hostUid}/ha/add-nodes/start`, body, { timeout: HA_START_TIMEOUT_MS }),
  haAddNodesJobs: (hostUid) => apiClient.post(`/${hostUid}/ha/add-nodes/jobs`, {}),
  // The HA jobs running on the host's CMS (CMS action jobs).
  haHeldJobs: (hostUid) => apiClient.post(`/${hostUid}/ha/add-nodes/held`, {}),
  haAddNodesStatus: (hostUid, uuid, offset) => apiClient.post(`/${hostUid}/ha/add-nodes/status`, { uuid, offset }),
  haAddNodesCancel: (hostUid, uuid) => apiClient.post(`/${hostUid}/ha/add-nodes/cancel`, { uuid }),
  // abandonNodes: nodes gone for good, left out of the undo (their undo lines stay, listed as abandoned).
  // overwriteChanged: undo also over the files changed again after the job (CMS keeps each as a copy first).
  haAddNodesRollback: (hostUid, uuid, nodes, abandonNodes = [], { overwriteChanged = false, confirmAbandonUnchecked = false } = {}) => apiClient.post(`/${hostUid}/ha/add-nodes/rollback`, {
    uuid, ...nodes, ...(abandonNodes.length ? { abandonNodes } : {}),
    ...(overwriteChanged ? { overwriteChanged: true } : {}), ...(confirmAbandonUnchecked && abandonNodes.length ? { confirmAbandonUnchecked: true } : {}),
  }, { timeout: HA_START_TIMEOUT_MS }),
  getHosts: () => {
    return apiClient.get('/host');
  },
  createGroup: (payload) => {
    return apiClient.post('/host/group', payload);
  },
  updateGroup: (groupId, payload) => {
    return apiClient.put(`/host/group/${groupId}`, payload);
  },
  deleteGroup: (groupId) => {
    return apiClient.delete(`/host/group/${groupId}`);
  },
  addHost: (payload) => {
    return apiClient.post('/host', payload);
  },
  loginToHost: (hostUid) => {
    return apiClient.post(`/${hostUid}/cms-auth/login`);
  },
  // Logs in to CMS with these settings and out again; nothing is saved.
  testConnection: ({ address, port, id, password }) => {
    return apiClient.post('/cms-auth/test', { address, port, id, password });
  },
  // A saved host's Test Connection: its settings with these changes, nothing saved.
  testSavedHostConnection: (hostUid, changes) => {
    return apiClient.post(`/${hostUid}/cms-auth/test`, changes);
  },
  // Logs in with changed settings; the server saves them only if it succeeds.
  connectHost: (hostUid, changes) => {
    return apiClient.post(`/${hostUid}/cms-auth/connect`, changes);
  },
  // Tells the server the user closed this host's session, so a reload
  // no longer restores it as connected.
  disconnectHost: (hostUid) => {
    return apiClient.post(`/${hostUid}/cms-auth/disconnect`);
  },
  getHaInfo: (hostUid) => {
    return apiClient.get(`/${hostUid}/cms-auth/ha-info`);
  },
  getHostEnv: (hostUid) => {
    return apiClient.get(`/${hostUid}/cms-config/env`);
  },
  deleteHost: (hostUid) => {
    return apiClient.delete(`/host/${hostUid}`);
  },
  editHost: (hostUid, payload) => {
    return apiClient.put(`/host/${hostUid}`, payload);
  },
  moveHost: (hostUid, targetGroupId) => {
    return apiClient.post(`/host/${hostUid}/move`, { targetGroupId });
  },
  getHostConfig: (hostUid, confname) => {
    return apiClient.get(`/${hostUid}/cms-config/all-sys-param?confname=${confname}`);
  },
  setHostConfig: (hostUid, payload) => {
    return apiClient.post(`/${hostUid}/cms-config/set-sys-param`, payload);
  },
  setHostPassword: (hostUid, payload) => {
    return apiClient.put(`/${hostUid}/cms-user/set-password`, payload);
  },
  getCmsUsers: (hostUid) => {
    return apiClient.get(`/${hostUid}/cms-user`);
  },
  addCmsUser: (hostUid, payload) => {
    return apiClient.post(`/${hostUid}/cms-user`, payload);
  },
  updateCmsUser: (hostUid, payload) => {
    return apiClient.put(`/${hostUid}/cms-user`, payload);
  },
  deleteCmsUser: (hostUid, targetid) => {
    return apiClient.delete(`/${hostUid}/cms-user/${targetid}`);
  },
  markGroupHa: (hostUid, groupName) => {
    return apiClient.post(`/host/${hostUid}/mark-ha`, groupName ? { groupName } : {});
  },
};
