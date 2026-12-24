import apiClient from '../../api/apiClient';

export const hostApi = {
  // POC (HA node add, run on the master or a single server): passwords go only into these requests.
  haAddNodesCheck: (hostUid, body) => apiClient.post(`/${hostUid}/ha/add-nodes/check-connection`, body),
  haAddNodesStart: (hostUid, body) => apiClient.post(`/${hostUid}/ha/add-nodes/start`, body),
  haAddNodesJobs: (hostUid) => apiClient.post(`/${hostUid}/ha/add-nodes/jobs`, {}),
  // The jobs of the host's CMS that hold the HA lock (either kind) and its HA group lock (CMS action jobs).
  haHeldJobs: (hostUid) => apiClient.post(`/${hostUid}/ha/add-nodes/held`, {}),
  haAddNodesStatus: (hostUid, uuid, offset) => apiClient.post(`/${hostUid}/ha/add-nodes/status`, { uuid, offset }),
  haAddNodesCancel: (hostUid, uuid) => apiClient.post(`/${hostUid}/ha/add-nodes/cancel`, { uuid }),
  // abandonNodes: nodes gone for good, left out of the undo (their undo lines stay, listed as abandoned).
  // overwriteChanged: undo also over the files changed again after the job (CMS keeps each as a copy first).
  haAddNodesRollback: (hostUid, uuid, nodes, abandonNodes = [], { takeOverLostOwner = false, overwriteChanged = false, confirmAbandonUnchecked = false } = {}) => apiClient.post(`/${hostUid}/ha/add-nodes/rollback`, {
    uuid, ...nodes, ...(abandonNodes.length ? { abandonNodes } : {}), ...(takeOverLostOwner ? { takeOverLostOwner: true } : {}),
    ...(overwriteChanged ? { overwriteChanged: true } : {}), ...(confirmAbandonUnchecked && abandonNodes.length ? { confirmAbandonUnchecked: true } : {}),
  }),
  haAddNodesCleanup: (hostUid, uuid, newNodes) => apiClient.post(`/${hostUid}/ha/add-nodes/cleanup`, { uuid, newNodes }),
  // The HA lock of a stopped job let go by force, after HA was brought back by hand (nothing undone).
  haAddNodesForceUnlock: (hostUid, uuid) => apiClient.post(`/${hostUid}/ha/add-nodes/force-unlock`, { uuid }),
  // The full restart of the HA group (every node stops, the old Master starts first): its plan checks every node.
  haRestartStart: (hostUid, body) => apiClient.post(`/${hostUid}/ha/restart/start`, body),
  haRestartJobs: (hostUid) => apiClient.post(`/${hostUid}/ha/restart/jobs`, {}),
  haRestartStatus: (hostUid, uuid, offset) => apiClient.post(`/${hostUid}/ha/restart/status`, { uuid, offset }),
  haRestartCancel: (hostUid, uuid) => apiClient.post(`/${hostUid}/ha/restart/cancel`, { uuid }),
  // A restart changes no file, so its undo (starting again the nodes it stopped) has nothing to overwrite.
  haRestartRollback: (hostUid, uuid, nodes, abandonNodes = [], { takeOverLostOwner = false, confirmAbandonUnchecked = false } = {}) => apiClient.post(`/${hostUid}/ha/restart/rollback`, {
    uuid, existingNodes: nodes.existingNodes, ...(abandonNodes.length ? { abandonNodes } : {}), ...(takeOverLostOwner ? { takeOverLostOwner: true } : {}),
    ...(confirmAbandonUnchecked && abandonNodes.length ? { confirmAbandonUnchecked: true } : {}),
  }),
  haRestartForceUnlock: (hostUid, uuid) => apiClient.post(`/${hostUid}/ha/restart/force-unlock`, { uuid }),
  haRestartForceUnlockLine: (hostUid, uuid) => apiClient.post(`/${hostUid}/ha/restart/force-unlock-line`, { uuid }),
  // That job's HA group lock line left on another node of it (its host is this one in NCA), removed after it.
  haAddNodesForceUnlockLine: (hostUid, uuid) => apiClient.post(`/${hostUid}/ha/add-nodes/force-unlock-line`, { uuid }),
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
