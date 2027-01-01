import { createSlice, createAsyncThunk } from '@reduxjs/toolkit';
import { hostApi } from './hostApi';
import { databaseApi } from '../database/databaseApi';
import { fetchDatabaseStartInfo } from '../database/databaseSlice';
import { fetchBrokerList } from '../broker/brokerSlice';
import { flattenHostsFromGroups, findGroupIdForHost } from './hostGroupUtils';
import { HA_NODE_STEP } from './haNodeStep';
import { hostLoginErrorMessage } from './hostLoginError';
import { getCM, getStoredLocale } from '../../constants/useCM';
import { findHaPeersNeedingMerge,
  findRegisteredHaPeersInSameGroup,
  findUndiscoveredHaPeers,
} from './haPeerUtils';

export { isHaPostLoginModalOpen, clearHaClusterLinkSessionNotices } from './haPeerUtils';

// A change of the selected host moves the host list's highlight with it, as
// the list did on its own before (the highlight may differ: a click on a host
// that is not connected highlights it without selecting it). Keeping the same
// host (a group click, a list update) leaves the highlight; choosing a host
// on purpose (setSelectedHost) always moves it.
function selectHostUid(state, hostUid) {
  if (state.selectedHostUid !== hostUid) state.highlightedHostUid = hostUid;
  state.selectedHostUid = hostUid;
}

function purgeHostClientState(state, hostUid) {
  state.authorizedHosts = state.authorizedHosts.filter((uid) => uid !== hostUid);
  delete state.haInfo[hostUid];
  delete state.hostEnvs[hostUid];
  if (state.cmsPermissions) delete state.cmsPermissions[hostUid];
  if (state.cmsPermissionsReads) delete state.cmsPermissionsReads[hostUid];
  delete state.hostAuthErrors[hostUid];
  if (state.hostNotResponding?.[hostUid]) delete state.hostNotResponding[hostUid];
  state.loggingInHosts = (state.loggingInHosts ?? []).filter((uid) => uid !== hostUid);
}

// A failed login records its message twice: per host (sidebar overlay,
// reconnect modal) and as the slice-wide `error` the host modals show. Only
// the per-host copy used to be cleared by a later login, so a success left
// the old failure in `error` for the next Add/Edit Host modal to show.
// `loginErrorHostUid` names the host that wrote `error`, so one host's retry
// can't clear another host's failure that happens to read the same.
function clearHostLoginError(state, hostUid) {
  const message = state.hostAuthErrors[hostUid];
  if (message === undefined) return;
  if (state.loginErrorHostUid === hostUid && state.error === message) {
    state.error = null;
    state.loginErrorHostUid = null;
  }
  delete state.hostAuthErrors[hostUid];
}

function syncHaInfoStorage(state) {
  try {
    localStorage.setItem('cubrid_ha_info', JSON.stringify(state.haInfo));
  } catch {
    // Storage may be blocked
  }
}

function applyHostGroupsResponse(state, hostGroups) {
  state.hostGroups = hostGroups || {};
  state.hosts = flattenHostsFromGroups(state.hostGroups);
  const validUids = new Set(state.hosts.map((h) => h.uid));
  state.authorizedHosts = state.authorizedHosts.filter((uid) => validUids.has(uid));
  for (const uid of Object.keys(state.haInfo)) {
    if (!validUids.has(uid)) delete state.haInfo[uid];
  }
  for (const uid of Object.keys(state.hostNotResponding ?? {})) {
    if (!validUids.has(uid)) delete state.hostNotResponding[uid];
  }
  for (const uid of Object.keys(state.hostEnvs)) {
    if (!validUids.has(uid)) delete state.hostEnvs[uid];
  }
  for (const uid of Object.keys(state.cmsPermissions ?? {})) {
    if (!validUids.has(uid)) delete state.cmsPermissions[uid];
  }
  for (const uid of Object.keys(state.hostAuthErrors)) {
    if (!validUids.has(uid)) delete state.hostAuthErrors[uid];
  }
  // A highlighted host that is gone (deleted without being selected): back
  // to the selected host, whose row is then highlighted again.
  if (state.highlightedHostUid && !validUids.has(state.highlightedHostUid)) {
    state.highlightedHostUid = validUids.has(state.selectedHostUid) ? state.selectedHostUid : null;
  }
  syncHaInfoStorage(state);
}

/** Keep selected host/group in sync after host_groups map changes (move, delete, etc.). */
function syncHostSelection(state) {
  if (state.selectedHostUid) {
    const groupId = findGroupIdForHost(state.hostGroups, state.selectedHostUid);
    if (groupId) {
      state.selectedGroupUid = groupId;
    } else {
      selectHostUid(state, null);
    }
  }

  if (state.selectedGroupUid && !state.hostGroups[state.selectedGroupUid]) {
    state.selectedGroupUid = null;
  }
}

// Async thunk to fetch hosts from API
export const fetchHosts = createAsyncThunk(
  'host/fetchHosts',
  async (_, { rejectWithValue }) => {
    try {
      const response = await hostApi.getHosts();
      return response.host_groups || {};
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

// Async thunk to add a new host
export const addHost = createAsyncThunk(
  'host/addHost',
  async (payload, { rejectWithValue }) => {
    try {
      const response = await hostApi.addHost(payload);
      return response.host_groups || {};
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

// Async thunk to delete a host
export const deleteHost = createAsyncThunk(
  'host/deleteHost',
  async (hostUid, { rejectWithValue }) => {
    try {
      const response = await hostApi.deleteHost(hostUid);
      return { hostUid, hostGroups: response.host_groups || {} };
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

// Async thunk to edit a host
export const editHost = createAsyncThunk(
  'host/editHost',
  async ({ hostUid, payload }, { rejectWithValue }) => {
    try {
      const response = await hostApi.editHost(hostUid, payload);
      return response.host_groups || {};
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

export const moveHost = createAsyncThunk(
  'host/moveHost',
  async ({ hostUid, targetGroupId }, { rejectWithValue }) => {
    try {
      const response = await hostApi.moveHost(hostUid, targetGroupId);
      return response.host_groups || {};
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

export const mergeHaPeers = createAsyncThunk(
  'host/mergeHaPeers',
  async ({ targetGroupId, peers }, { dispatch, rejectWithValue }) => {
    try {
      for (const peer of peers) {
        await dispatch(moveHost({ hostUid: peer.hostUid, targetGroupId })).unwrap();
      }
      return { mergedCount: peers.length, targetGroupId };
    } catch (err) {
      return rejectWithValue(typeof err === 'string' ? err : err?.message || getCM(getStoredLocale()).mergeHaPeersFailedMsg);
    }
  }
);

export const markGroupHa = createAsyncThunk(
  'host/markGroupHa',
  async ({ hostUid, groupName }, { rejectWithValue }) => {
    try {
      const response = await hostApi.markGroupHa(hostUid, groupName);
      return response.host_groups || {};
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

export const createHostGroup = createAsyncThunk(
  'host/createHostGroup',
  async ({ name }, { rejectWithValue }) => {
    try {
      const response = await hostApi.createGroup({ name });
      return response.host_groups || {};
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

export const updateHostGroup = createAsyncThunk(
  'host/updateHostGroup',
  async ({ groupId, payload }, { rejectWithValue }) => {
    try {
      const response = await hostApi.updateGroup(groupId, payload);
      return response.host_groups || {};
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

export const deleteHostGroup = createAsyncThunk(
  'host/deleteHostGroup',
  async (groupId, { rejectWithValue, getState }) => {
    try {
      const group = getState().host.hostGroups[groupId];
      const removedHostUids = Object.keys(group?.hosts || {});
      const response = await hostApi.deleteGroup(groupId);
      return { groupId, hostGroups: response.host_groups || {}, removedHostUids };
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

export const setHostPassword = createAsyncThunk(
  'host/setHostPassword',
  async ({ hostUid, payload }, { rejectWithValue }) => {
    try {
      await hostApi.setHostPassword(hostUid, payload);
      return hostUid;
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

// One line naming each service step ('start' or 'stop') that failed and why.
const serviceStepName = (name, CM) => (
  { brokers: CM.serviceStepBrokers, databases: CM.serviceStepDatabases, [HA_NODE_STEP]: CM.haNodeStepName }[name] ?? name
);
export const formatServiceFailures = (action, failures, CM = getCM(getStoredLocale())) => (
  CM.serviceFailuresMsg(action, failures.map((failure) => `${serviceStepName(failure.name, CM)} (${failureText(failure, CM)})`))
);

// Async thunk to start CUBRID service (Brokers + Auto-start Databases, and
// one node-wide ha_start on an HA host) — the backend does brokers →
// cubridconf-driven database start in one call.
export const startService = createAsyncThunk(
  'host/startService',
  async (hostUid, { dispatch, rejectWithValue }) => {
    try {
      dispatch(hostSlice.actions.setServiceProgressMessage(getCM(getStoredLocale()).serviceStartingProgress));
      const { failed = [], skipped = [] } = await databaseApi.startWholeService(hostUid);

      dispatch(hostSlice.actions.setServiceProgressMessage(getCM(getStoredLocale()).refreshingStatusProgress));
      dispatch(fetchDatabaseStartInfo(hostUid));
      dispatch(fetchBrokerList(hostUid));
      dispatch(refreshHaInfo(hostUid));
      // Partial results come back as they are, so the caller can show the
      // failed and the skipped (not logged in) databases together.
      return {
        problem: failed.length > 0 ? formatServiceFailures('start', failed) : '',
        skipped,
        haNodeFailed: failed.some((f) => f.name === HA_NODE_STEP),
      };
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

// Async thunk to stop CUBRID service (All Databases, with one node-wide
// ha_stop on an HA host, then All Brokers) — the backend does database
// stop → brokers in one call.
export const stopService = createAsyncThunk(
  'host/stopService',
  async (hostUid, { dispatch, rejectWithValue }) => {
    try {
      dispatch(hostSlice.actions.setServiceProgressMessage(getCM(getStoredLocale()).serviceStoppingProgress));
      const { failed = [], skipped = [] } = await databaseApi.stopWholeService(hostUid);

      dispatch(hostSlice.actions.setServiceProgressMessage(getCM(getStoredLocale()).refreshingStatusProgress));
      dispatch(fetchDatabaseStartInfo(hostUid));
      dispatch(fetchBrokerList(hostUid));
      dispatch(refreshHaInfo(hostUid));
      // Partial results come back as they are, so the caller can show the
      // failed and the skipped (not logged in) databases together.
      return { problem: failed.length > 0 ? formatServiceFailures('stop', failed) : '', skipped };
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

// loginToHost takes a host uid, or { hostUid, changes } to log in with changed
// settings that the server saves only if the login succeeds.
const loginHostUid = (arg) => (typeof arg === 'string' ? arg : arg?.hostUid);

// Async thunk to explicitly login/forward to a specific host
export const loginToHost = createAsyncThunk(
  'host/loginToHost',
  async (arg, { rejectWithValue, getState, dispatch }) => {
    const hostUid = loginHostUid(arg);
    const changes = typeof arg === 'string' ? undefined : arg?.changes;
    // Same locale source as useCM: the message is stored as shown.
    const CM = getCM(getState().user?.preferences?.uiLocale ?? getStoredLocale());
    try {
      const response = changes ? await hostApi.connectHost(hostUid, changes) : await hostApi.loginToHost(hostUid);
      // The API returns { success: true, isHA: boolean, ... }
      if (
        response === false ||
        response?.data === false ||
        (response && typeof response === 'object' && response.success === false)
      ) {
        return rejectWithValue(CM.hostLoginFailedMsg);
      }
      // Logged in and saved, but the server could not read the HA details in time.
      if (response?.haInfoUnavailable) dispatch(refreshHaInfo(hostUid));
      return { hostUid, ...response };
    } catch (err) {
      return rejectWithValue(hostLoginErrorMessage(err, CM));
    }
  }
);

// After the user disconnects a host: best effort, since the connection is
// already gone from this tab either way.
export const forgetHostSession = createAsyncThunk(
  'host/forgetHostSession',
  async (hostUid) => {
    try {
      await hostApi.disconnectHost(hostUid);
    } catch {
      // A failure only means a reload may show the host as connected again.
    }
  }
);

// Async thunk to re-derive a host's HA badge (role/peers) without a full
// relogin — used after anything that can change HA role server-side
// (Service Start/Stop's ha_start/ha_stop) and by the manual server-list
// refresh, since haInfo is otherwise only ever populated at login time.
export const refreshHaInfo = createAsyncThunk(
  'host/refreshHaInfo',
  async (hostUid, { rejectWithValue }) => {
    try {
      const response = await hostApi.getHaInfo(hostUid);
      return { hostUid, ...response };
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

// First host list of the tab: fetchHosts restores hosts whose CMS session is
// still alive (see authorizedHostsHydrated); they skip the login that
// normally fills haInfo, so re-derive it for them, without a new session.
export const loadHosts = createAsyncThunk(
  'host/loadHosts',
  async (_, { dispatch, getState }) => {
    const before = new Set(getState().host.authorizedHosts);
    await dispatch(fetchHosts());
    const restored = getState().host.authorizedHosts.filter((uid) => !before.has(uid));
    await Promise.all(restored.map((hostUid) => dispatch(refreshHaInfo(hostUid))));
    return true;
  }
);

// Async thunk for a manual "refresh" of the whole server list: re-fetches
// the host/group tree, re-derives HA info, and re-resolves each host's
// param schema (paramSchemas, part of fetchHostEnv's response) for every
// logged-in host. The schema is otherwise only fetched once per host (at
// activation/login) and cached in `hostEnvs` — this manual refresh is the
// one place it's deliberately re-pulled, in case the connected engine's
// version changed since then (e.g. the DBA upgraded it without the user
// re-logging in to this app). Scoped to this explicit, infrequent action
// only — NOT to the background-polling broker/db list refreshes
// (MonitoringProvider etc.), which would otherwise re-resolve the schema
// on every poll tick for no reason.
// It also re-reads each logged-in host's databases (start-info) as a
// foreground read, the kind that moves the resource tree: the background
// polls never do, so the tree's running state would otherwise stay as it
// was at the last explicit read. Its brokers the same way, for the broker
// tree. A host whose read fails keeps the lists it last gave
// (keepListsOnFailure) rather than an empty tree. The reads start together:
// none uses another's answer, so a host that does not answer its HA read
// does not hold back the others' trees.
export const refreshServerList = createAsyncThunk(
  'host/refreshServerList',
  async (_, { dispatch, getState }) => {
    await dispatch(fetchHosts());
    const { authorizedHosts } = getState().host;
    await Promise.all(authorizedHosts.flatMap((hostUid) => [
      dispatch(refreshHaInfo(hostUid)),
      dispatch(fetchHostEnv(hostUid)),
      dispatch(fetchDatabaseStartInfo({ hostUid, keepListsOnFailure: true })),
      dispatch(fetchBrokerList({ hostUid, keepListsOnFailure: true })),
    ]));
    return true;
  }
);

// Async thunk to fetch host environment (which contains the version)
export const fetchHostEnv = createAsyncThunk(
  'host/fetchHostEnv',
  async (hostUid, { rejectWithValue }) => {
    try {
      const response = await hostApi.getHostEnv(hostUid);
      return { hostUid, env: response };
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

// The permissions of the CMS account a host is connected with, read once
// per connection (see cmsPermissions in the state). Skipped while a read is
// pending or done; a failed read stays `false` until the host reconnects.
export const fetchCmsPermissions = createAsyncThunk(
  'host/fetchCmsPermissions',
  async (hostUid, { rejectWithValue }) => {
    try {
      return { hostUid, permissions: await hostApi.getCmsPermissions(hostUid) };
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  },
  { condition: (hostUid, { getState }) => getState().host.cmsPermissions?.[hostUid] === undefined }
);

export const fetchCmsUsers = createAsyncThunk(
  'host/fetchCmsUsers',
  async (hostUid, { rejectWithValue }) => {
    try {
      const response = await hostApi.getCmsUsers(hostUid);
      // Flatten the nested [ { user: [...] } ] structure from CMS
      const userlist = (response.userlist || []).flatMap(item => item.user || item);
      return { hostUid, userlist };
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

// The user's language, for an error the server reports by code.

export const addCmsUser = createAsyncThunk(
  'host/addCmsUser',
  async ({ hostUid, payload }, { rejectWithValue }) => {
    try {
      const response = await hostApi.addCmsUser(hostUid, payload);
      const userlist = (response.userlist || []).flatMap(item => item.user || item);
      return { hostUid, userlist };
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

export const updateCmsUser = createAsyncThunk(
  'host/updateCmsUser',
  async ({ hostUid, payload }, { rejectWithValue }) => {
    try {
      const response = await hostApi.updateCmsUser(hostUid, payload);
      const userlist = (response.userlist || []).flatMap(item => item.user || item);
      return { hostUid, userlist };
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

export const deleteCmsUser = createAsyncThunk(
  'host/deleteCmsUser',
  async ({ hostUid, targetid }, { rejectWithValue }) => {
    try {
      const response = await hostApi.deleteCmsUser(hostUid, targetid);
      const userlist = (response.userlist || []).flatMap(item => item.user || item);
      return { hostUid, userlist };
    } catch (err) {
      return rejectWithValue(requestErrorText(err));
    }
  }
);

const initialState = {
  isAddHostModalOpen: false,
  isDeleteHostModalOpen: false,
  isEditHostModalOpen: false,
  isCreateGroupModalOpen: false,
  isRenameGroupModalOpen: false,
  isDeleteGroupModalOpen: false,
  isManageGroupMembersModalOpen: false,
  groupToEditId: null,
  groupToEditName: null,
  hostToDeleteUid: null,
  hostToDeleteAlias: null,
  hostToEditUid: null,
  // Edit Host opened because the host turned down its saved password: the
  // password field starts open instead of behind "change".
  editHostPasswordRejected: false,
  isServerVersionModalOpen: false,
  serverVersionHostUid: null,
  hosts: [],
  hostGroups: {},
  authorizedHosts: [], // Array of hostUids that have active forwarded sessions
  // One-time only (see fetchHosts.fulfilled): whether this tab has already
  // seeded authorizedHosts from the server's cmsSessionExpiresAt. Must not
  // re-run on every later fetchHosts (manual refresh, after add/edit/delete),
  // or a host the user disconnected in this tab would come back as connected.
  authorizedHostsHydrated: false,
  hostEnvs: {}, // Cache of environment info (version, paths, etc) indexed by hostUid
  // Per hostUid, the CMS account's permissions (cmsPermissions.js): null while
  // read, false if the read failed, missing until read.
  cmsPermissions: {},
  // Per hostUid, the requestId of its pending fetchCmsPermissions.
  cmsPermissionsReads: {},
  haInfo: JSON.parse(localStorage.getItem('cubrid_ha_info') || '{}'), // Cache of HA info (isHA, currentNodeType, haNodes) indexed by hostUid
  suggestedHaNodes: [],
  suggestedHaGroupId: null,
  suggestedHaAnchorHostUid: null, // Host whose HA login surfaced these peers — moved into a new group if the user opts in
  isDiscoveryModalOpen: false, // Visibility of the discovery modal
  pendingHaMerge: null,
  isHaMergeModalOpen: false,
  haClusterLinkNotice: null,
  isHaClusterLinkModalOpen: false,
  hostsAwaitingHaLogin: [], // Host UIDs pending first HA post-login side effects (import/add batch)
  initialHostData: null, // Data to pre-fill AddHostModal
  selectedHostUid: null,
  // The row highlighted in the host list. A click on a host that is not
  // connected highlights it without selecting it (that takes a login).
  highlightedHostUid: null,
  selectedGroupUid: null,
  loading: false,
  isLoggingIntoHost: false,
  isServiceOperating: false,
  serviceOperationType: null, // 'start' or 'stop'
  serviceProgressMessage: '',
  hostAuthErrors: {}, // { [hostUid]: errorMessage }
  isImportExportModalOpen: false,
  importExportMode: 'export', // 'import' or 'export'
  skipAutoHostLogin: false, // import batch: do not auto CMS-login on selectedHostUid change
  isBatchHostLogin: false,
  isChangePasswordModalOpen: false,
  changePasswordHostUid: null,
  cmsUsers: {}, // { [hostUid]: [] }
  cmsUsersLoading: {}, // { [hostUid]: boolean }
  isCmsUserManagementModalOpen: false,
  // The host whose CMS users the modal manages (the one right-clicked), not
  // necessarily the selected one.
  cmsUserManagementHostUid: null,
  isEditCmsUserModalOpen: false,
  cmsUserToEdit: null, // { hostUid, user }
  error: null,
  loginErrorHostUid: null, // host whose failed login wrote `error`
  reconnectQueue: [],
  // Hosts in reconnectQueue whose saved password no longer works, so the
  // reconnect window asks for the new one (askHostPassword).
  reconnectPasswordHosts: [],
  // Why a host is in reconnectQueue when it is not a lost session:
  // 'unreachable' (its CMS could not be reached, see hostUnreachable).
  reconnectReasons: {}, // { [hostUid]: 'unreachable' }
  // Connected hosts whose CMS did not answer their last request (cms/no_response
  // that did not yet open the reconnect window, see apiClient); cleared by the
  // next request for the host that reaches CMS. Shown as "Not responding".
  hostNotResponding: {}, // { [hostUid]: true }
  // Hosts whose own login (loginToHost: double-click, Reconnect, batch,
  // silent re-login) is running, for the status dot.
  loggingInHosts: [],
};

const hostSlice = createSlice({
  name: 'host',
  initialState,
  reducers: {
    openAddHostModal: (state, action) => {
      state.isAddHostModalOpen = true;
      state.initialHostData = action.payload || null;
    },
    closeAddHostModal: (state) => {
      state.isAddHostModalOpen = false;
      state.initialHostData = null;
    },
    // A host chosen on purpose (its tab, a click, the dashboard): highlighted
    // too, even when it was selected already.
    setSelectedHost: (state, action) => {
      selectHostUid(state, action.payload);
      state.highlightedHostUid = action.payload;
      const gid = findGroupIdForHost(state.hostGroups, action.payload);
      if (gid) state.selectedGroupUid = gid;
    },
    setHighlightedHost: (state, action) => {
      state.highlightedHostUid = action.payload ?? null;
    },
    setSelectedGroup: (state, action) => {
      const { groupId, hostUid } = action.payload;
      state.selectedGroupUid = groupId;
      selectHostUid(state, hostUid || null);
    },
    setServiceProgressMessage: (state, action) => {
      state.serviceProgressMessage = action.payload;
    },
    revokeHostLogin: (state, action) => {
      const hostUid = action.payload;
      state.authorizedHosts = state.authorizedHosts.filter(uid => uid !== hostUid);
      // Reset specific host data. Its HA role is only known while connected;
      // the next login reads it again.
      delete state.hostEnvs[hostUid];
      if (state.cmsPermissions) delete state.cmsPermissions[hostUid];
      if (state.cmsPermissionsReads) delete state.cmsPermissionsReads[hostUid];
      delete state.haInfo[hostUid];
      syncHaInfoStorage(state);
      if (state.hostAuthErrors[hostUid]) delete state.hostAuthErrors[hostUid];
      if (state.reconnectReasons?.[hostUid]) delete state.reconnectReasons[hostUid];
      if (state.hostNotResponding?.[hostUid]) delete state.hostNotResponding[hostUid];
      // Reset general error if it was likely related to this host
      state.error = null;
    },
    openDeleteHostModal: (state, action) => {
      state.isDeleteHostModalOpen = true;
      state.hostToDeleteUid = action.payload.hostUid;
      state.hostToDeleteAlias = action.payload.alias;
    },
    closeDeleteHostModal: (state) => {
      state.isDeleteHostModalOpen = false;
      state.hostToDeleteUid = null;
      state.hostToDeleteAlias = null;
    },
    // Payload: the hostUid, or { hostUid, passwordRejected } when a login
    // with the saved password was just turned down.
    openEditHostModal: (state, action) => {
      const { hostUid, passwordRejected = false } = typeof action.payload === 'object' && action.payload !== null
        ? action.payload
        : { hostUid: action.payload };
      state.isEditHostModalOpen = true;
      state.hostToEditUid = hostUid; // Just need the hostUid, we can look up the rest
      state.editHostPasswordRejected = Boolean(passwordRejected);
    },
    closeEditHostModal: (state) => {
      state.isEditHostModalOpen = false;
      state.hostToEditUid = null;
      state.editHostPasswordRejected = false;
    },
    openCreateGroupModal: (state) => {
      state.isCreateGroupModalOpen = true;
      state.groupToEditId = null;
      state.groupToEditName = null;
    },
    closeCreateGroupModal: (state) => {
      state.isCreateGroupModalOpen = false;
    },
    openRenameGroupModal: (state, action) => {
      state.isRenameGroupModalOpen = true;
      state.groupToEditId = action.payload.groupId;
      state.groupToEditName = action.payload.name;
    },
    closeRenameGroupModal: (state) => {
      state.isRenameGroupModalOpen = false;
      state.groupToEditId = null;
      state.groupToEditName = null;
    },
    openDeleteGroupModal: (state, action) => {
      state.isDeleteGroupModalOpen = true;
      state.groupToEditId = action.payload.groupId;
      state.groupToEditName = action.payload.name;
    },
    closeDeleteGroupModal: (state) => {
      state.isDeleteGroupModalOpen = false;
      state.groupToEditId = null;
      state.groupToEditName = null;
    },
    openManageGroupMembersModal: (state, action) => {
      state.isManageGroupMembersModalOpen = true;
      state.groupToEditId = action.payload.groupId;
      state.groupToEditName = action.payload.name;
    },
    closeManageGroupMembersModal: (state) => {
      state.isManageGroupMembersModalOpen = false;
      state.groupToEditId = null;
      state.groupToEditName = null;
    },
    openServerVersionModal: (state, action) => {
      state.isServerVersionModalOpen = true;
      state.serverVersionHostUid = action.payload;
    },
    setSuggestedHaNodes: (state, action) => {
      const payload = Array.isArray(action.payload)
        ? { nodes: action.payload, groupId: null, anchorHostUid: null }
        : action.payload;
      state.suggestedHaNodes = payload.nodes || [];
      state.suggestedHaGroupId = payload.groupId ?? null;
      state.suggestedHaAnchorHostUid = payload.anchorHostUid ?? null;
      state.isDiscoveryModalOpen = (payload.nodes || []).length > 0;
    },
    setSuggestedHaGroupId: (state, action) => {
      state.suggestedHaGroupId = action.payload ?? null;
    },
    clearSuggestedHaNodes: (state) => {
      state.suggestedHaNodes = [];
      state.suggestedHaGroupId = null;
      state.suggestedHaAnchorHostUid = null;
      state.isDiscoveryModalOpen = false;
    },
    openDiscoveryModal: (state) => {
      state.isDiscoveryModalOpen = true;
    },
    closeDiscoveryModal: (state) => {
      state.isDiscoveryModalOpen = false;
    },
    setPendingHaMerge: (state, action) => {
      state.pendingHaMerge = action.payload;
      state.isHaMergeModalOpen = !!action.payload?.peers?.length;
    },
    clearPendingHaMerge: (state) => {
      state.pendingHaMerge = null;
      state.isHaMergeModalOpen = false;
    },
    setHaClusterLinkNotice: (state, action) => {
      state.haClusterLinkNotice = action.payload;
      state.isHaClusterLinkModalOpen = !!action.payload?.peers?.length;
    },
    clearHaClusterLinkNotice: (state) => {
      state.haClusterLinkNotice = null;
      state.isHaClusterLinkModalOpen = false;
    },
    queueHostAwaitingHaLogin: (state, action) => {
      const uid = action.payload;
      if (uid && !state.hostsAwaitingHaLogin.includes(uid)) {
        state.hostsAwaitingHaLogin.push(uid);
      }
    },
    removeHostAwaitingHaLogin: (state, action) => {
      const uid = action.payload;
      state.hostsAwaitingHaLogin = state.hostsAwaitingHaLogin.filter((id) => id !== uid);
    },
    closeServerVersionModal: (state) => {
      state.isServerVersionModalOpen = false;
      state.serverVersionHostUid = null;
    },
    openImportExportModal: (state, action) => {
      state.isImportExportModalOpen = true;
      state.importExportMode = action.payload; // 'import' or 'export'
    },
    closeImportExportModal: (state) => {
      state.isImportExportModalOpen = false;
      state.skipAutoHostLogin = false;
    },
    setSkipAutoHostLogin: (state, action) => {
      state.skipAutoHostLogin = Boolean(action.payload);
    },
    openChangePasswordModal: (state, action) => {
      state.isChangePasswordModalOpen = true;
      state.changePasswordHostUid = action.payload;
    },
    closeChangePasswordModal: (state) => {
      state.isChangePasswordModalOpen = false;
      state.changePasswordHostUid = null;
    },
    clearHostError: (state) => {
      state.error = null;
    },
    openCmsUserManagementModal: (state, action) => {
      state.isCmsUserManagementModalOpen = true;
      state.cmsUserManagementHostUid = action.payload ?? state.selectedHostUid;
    },
    closeCmsUserManagementModal: (state) => {
      state.isCmsUserManagementModalOpen = false;
      state.cmsUserManagementHostUid = null;
    },
    openEditCmsUserModal: (state, action) => {
      state.isEditCmsUserModalOpen = true;
      state.cmsUserToEdit = action.payload; // { hostUid, user } (user is null for add)
    },
    closeEditCmsUserModal: (state) => {
      state.isEditCmsUserModalOpen = false;
      state.cmsUserToEdit = null;
    },
    openReconnectModal: (state, action) => {
      const hostUid = action.payload;
      if (hostUid && !state.reconnectQueue.includes(hostUid)) {
        state.reconnectQueue.push(hostUid);
      }
    },
    closeReconnectModal: (state) => {
      const hostUid = state.reconnectQueue.shift();
      state.reconnectPasswordHosts = (state.reconnectPasswordHosts ?? []).filter((uid) => uid !== hostUid);
      if (hostUid && state.reconnectReasons?.[hostUid]) delete state.reconnectReasons[hostUid];
    },
    // The CMS account this host logs in with got a new password (Edit CMS
    // User): ask for it instead of logging in again with the saved one.
    askHostPassword: (state, action) => {
      const hostUid = action.payload;
      if (!hostUid) return;
      if (!state.reconnectQueue.includes(hostUid)) state.reconnectQueue.push(hostUid);
      state.reconnectPasswordHosts = [...new Set([...(state.reconnectPasswordHosts ?? []), hostUid])];
    },
    // The host's CMS could not be reached (stopped, its port changed, the
    // host down): the reconnect window, saying that. The host stays in
    // authorizedHosts so Reconnect keeps every screen; its polling pauses
    // while it is in the queue.
    hostUnreachable: (state, action) => {
      const hostUid = action.payload;
      if (!hostUid) return;
      if (!state.reconnectQueue.includes(hostUid)) state.reconnectQueue.push(hostUid);
      state.reconnectReasons = { ...(state.reconnectReasons ?? {}), [hostUid]: 'unreachable' };
      // The reconnect window says it now; a later login starts afresh.
      if (state.hostNotResponding?.[hostUid]) delete state.hostNotResponding[hostUid];
    },
    // Set and cleared by apiClient only, without requests of their own; the
    // same failure reported by several screens leaves the flag as it is.
    hostNotResponding: (state, action) => {
      const hostUid = action.payload;
      if (!hostUid || state.hostNotResponding?.[hostUid]) return;
      state.hostNotResponding = { ...(state.hostNotResponding ?? {}), [hostUid]: true };
    },
    hostResponding: (state, action) => {
      const hostUid = action.payload;
      if (hostUid && state.hostNotResponding?.[hostUid]) delete state.hostNotResponding[hostUid];
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchHosts.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchHosts.fulfilled, (state, action) => {
        state.loading = false;
        applyHostGroupsResponse(state, action.payload);
        // First fetchHosts of this tab only (see authorizedHostsHydrated).
        // cmsSessionExpiresAt is when the server expects the host's CMS token
        // to expire: CMS drops a token left unused for its token_active_time
        // (cm.conf, 7200s by default) and renews it on every request. Before
        // then a reload restores the host as connected. If the token is gone
        // anyway (e.g. the same CMS user logged in elsewhere), the first
        // request gets a 401 and the existing reconnect modal opens (apiClient.js).
        if (!state.authorizedHostsHydrated) {
          const now = Date.now();
          for (const host of state.hosts) {
            if (host.cmsSessionExpiresAt > now && !state.authorizedHosts.includes(host.uid)) {
              state.authorizedHosts.push(host.uid);
            }
          }
          state.authorizedHostsHydrated = true;
          // HA roles saved by an earlier session, for hosts that did not come
          // back connected, are out of date.
          for (const uid of Object.keys(state.haInfo)) {
            if (!state.authorizedHosts.includes(uid)) delete state.haInfo[uid];
          }
          syncHaInfoStorage(state);
        }
      })
      .addCase(fetchHosts.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload;
      })
      .addCase(addHost.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(addHost.fulfilled, (state, action) => {
        state.loading = false;
        const prevUids = new Set(state.hosts.map((h) => h.uid));
        applyHostGroupsResponse(state, action.payload);
        const newHost = state.hosts.find((h) => !prevUids.has(h.uid));
        if (newHost) {
          if (!state.hostsAwaitingHaLogin.includes(newHost.uid)) {
            state.hostsAwaitingHaLogin.push(newHost.uid);
          }
          if (!state.skipAutoHostLogin) {
            selectHostUid(state, newHost.uid);
            state.selectedGroupUid = findGroupIdForHost(state.hostGroups, newHost.uid);
          }
        }
        state.isAddHostModalOpen = false;
      })
      .addCase(addHost.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload; // AddHostModal can also show this
      })
      .addCase(loginToHost.pending, (state, action) => {
        if (!state.isBatchHostLogin) {
          state.isLoggingIntoHost = true;
          state.loading = true;
        }
        // Clean up previous error for this host if any
        clearHostLoginError(state, loginHostUid(action.meta.arg));
        const loggingIn = loginHostUid(action.meta.arg);
        if (loggingIn && !(state.loggingInHosts ?? []).includes(loggingIn)) {
          state.loggingInHosts = [...(state.loggingInHosts ?? []), loggingIn];
        }
      })
      .addCase(loginToHost.fulfilled, (state, action) => {
        state.loggingInHosts = (state.loggingInHosts ?? []).filter((uid) => uid !== loginHostUid(action.meta.arg));
        if (!state.isBatchHostLogin) {
          state.isLoggingIntoHost = false;
          state.loading = false;
        }
        const { hostUid, ...haInfo } = action.payload;
        // Again here: a concurrent attempt for this host (e.g. the silent
        // re-login in apiClient) may have failed after this one started.
        clearHostLoginError(state, hostUid);
        if (state.hostNotResponding?.[hostUid]) delete state.hostNotResponding[hostUid];
        if (!state.authorizedHosts.includes(hostUid)) {
          state.authorizedHosts.push(hostUid);
        }
        state.reconnectQueue = state.reconnectQueue.filter((uid) => uid !== hostUid);
        state.reconnectPasswordHosts = (state.reconnectPasswordHosts ?? []).filter((uid) => uid !== hostUid);
        state.haInfo[hostUid] = haInfo;
        localStorage.setItem('cubrid_ha_info', JSON.stringify(state.haInfo));
        // A new connection, maybe with another CMS account: read them again.
        if (state.cmsPermissions) delete state.cmsPermissions[hostUid];
        if (state.cmsPermissionsReads) delete state.cmsPermissionsReads[hostUid];

        // If this is the host's first-ever login, queue HA discovery side effects.
        // initialLogin is true in the Redux hosts state (set when host was added) until
        // this point — the server already cleared it during CMS auth, but the Redux
        // state hasn't been re-fetched yet, so we can still read the original value.
        const host = state.hosts.find((h) => h.uid === hostUid);
        if (host?.initialLogin === true) {
          if (!state.hostsAwaitingHaLogin.includes(hostUid)) {
            state.hostsAwaitingHaLogin.push(hostUid);
          }
          host.initialLogin = false;
        }
      })
      .addCase(loginToHost.rejected, (state, action) => {
        state.loggingInHosts = (state.loggingInHosts ?? []).filter((uid) => uid !== loginHostUid(action.meta.arg));
        if (!state.isBatchHostLogin) {
          state.isLoggingIntoHost = false;
          state.loading = false;
        }
        const hostUid = loginHostUid(action.meta.arg);
        state.hostAuthErrors[hostUid] = action.payload;
        // A host still connected (a failed Reconnect keeps its screens) keeps
        // its HA role; one that is not has none to show.
        if (!state.authorizedHosts.includes(hostUid) && state.haInfo[hostUid]) {
          delete state.haInfo[hostUid];
          syncHaInfoStorage(state);
        }
        if (!state.isBatchHostLogin) {
          state.error = action.payload;
          state.loginErrorHostUid = hostUid;
        }
      })
      // Silent background refresh — no loading/error state, so a failure
      // (e.g. a host that went offline) doesn't surface an error banner.
      .addCase(refreshHaInfo.fulfilled, (state, action) => {
        const { hostUid, ...haInfo } = action.payload;
        state.haInfo[hostUid] = haInfo;
        syncHaInfoStorage(state);
      })
      .addCase(deleteHost.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(deleteHost.fulfilled, (state, action) => {
        state.loading = false;
        const { hostUid, hostGroups } = action.payload;
        applyHostGroupsResponse(state, hostGroups);
        purgeHostClientState(state, hostUid);
        syncHostSelection(state);
        syncHaInfoStorage(state);
      })
      .addCase(deleteHost.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload;
      })
      .addCase(editHost.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(editHost.fulfilled, (state, action) => {
        state.loading = false;
        applyHostGroupsResponse(state, action.payload);
      })
      .addCase(editHost.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload;
      })
      .addCase(moveHost.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(moveHost.fulfilled, (state, action) => {
        state.loading = false;
        applyHostGroupsResponse(state, action.payload);
        syncHostSelection(state);
      })
      .addCase(moveHost.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload;
      })
      .addCase(mergeHaPeers.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(mergeHaPeers.fulfilled, (state) => {
        state.loading = false;
      })
      .addCase(mergeHaPeers.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload;
      })
      .addCase(setHostPassword.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(setHostPassword.fulfilled, (state) => {
        state.loading = false;
      })
      .addCase(setHostPassword.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload;
      })
      .addCase(startService.pending, (state) => {
        state.isServiceOperating = true;
        state.serviceOperationType = 'start';
        state.error = null;
      })
      .addCase(startService.fulfilled, (state) => {
        state.isServiceOperating = false;
        state.serviceOperationType = null;
      })
      .addCase(startService.rejected, (state, action) => {
        state.isServiceOperating = false;
        state.serviceOperationType = null;
        state.error = action.payload;
      })
      .addCase(stopService.pending, (state) => {
        state.isServiceOperating = true;
        state.serviceOperationType = 'stop';
        state.error = null;
      })
      .addCase(stopService.fulfilled, (state) => {
        state.isServiceOperating = false;
        state.serviceOperationType = null;
      })
      .addCase(stopService.rejected, (state, action) => {
        state.isServiceOperating = false;
        state.serviceOperationType = null;
        state.error = action.payload;
      })
      .addCase(markGroupHa.fulfilled, (state, action) => {
        applyHostGroupsResponse(state, action.payload);
      })
      .addCase(createHostGroup.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(createHostGroup.fulfilled, (state, action) => {
        state.loading = false;
        applyHostGroupsResponse(state, action.payload);
        state.isCreateGroupModalOpen = false;
      })
      .addCase(createHostGroup.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload;
      })
      .addCase(updateHostGroup.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(updateHostGroup.fulfilled, (state, action) => {
        state.loading = false;
        applyHostGroupsResponse(state, action.payload);
        state.isRenameGroupModalOpen = false;
        state.groupToEditId = null;
        state.groupToEditName = null;
      })
      .addCase(updateHostGroup.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload;
      })
      .addCase(deleteHostGroup.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(deleteHostGroup.fulfilled, (state, action) => {
        state.loading = false;
        const { hostGroups, removedHostUids = [] } = action.payload;
        applyHostGroupsResponse(state, hostGroups);
        const removedSet = new Set(removedHostUids);
        if (removedSet.has(state.selectedHostUid)) {
          selectHostUid(state, null);
        }
        syncHostSelection(state);
        removedHostUids.forEach((uid) => purgeHostClientState(state, uid));
        syncHaInfoStorage(state);
      })
      .addCase(deleteHostGroup.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload;
      })
      .addCase(fetchHostEnv.fulfilled, (state, action) => {
        const { hostUid, env } = action.payload;
        state.hostEnvs[hostUid] = env;
      })
      // null marks "fetch failed, nothing cached" (undefined = not fetched
      // yet); a failed refresh keeps the last environment.
      .addCase(fetchHostEnv.rejected, (state, action) => {
        const hostUid = action.meta.arg;
        if (state.hostEnvs[hostUid] === undefined) state.hostEnvs[hostUid] = null;
      })
      // Only the host's latest read sets the result: one that ends after a
      // reconnect cleared the entry (a read refused while the session was
      // lost, say) would otherwise keep the new connection from reading them.
      .addCase(fetchCmsPermissions.pending, (state, action) => {
        state.cmsPermissions = { ...state.cmsPermissions, [action.meta.arg]: null };
        state.cmsPermissionsReads = { ...state.cmsPermissionsReads, [action.meta.arg]: action.meta.requestId };
      })
      .addCase(fetchCmsPermissions.fulfilled, (state, action) => {
        const hostUid = action.payload.hostUid;
        if (state.cmsPermissionsReads?.[hostUid] !== action.meta.requestId) return;
        delete state.cmsPermissionsReads[hostUid];
        state.cmsPermissions[hostUid] = action.payload.permissions;
      })
      .addCase(fetchCmsPermissions.rejected, (state, action) => {
        const hostUid = action.meta.arg;
        if (action.meta.condition || state.cmsPermissionsReads?.[hostUid] !== action.meta.requestId) return;
        delete state.cmsPermissionsReads[hostUid];
        state.cmsPermissions[hostUid] = false;
      })
      // CMS Users fetching
      .addCase(fetchCmsUsers.pending, (state, action) => {
        state.cmsUsersLoading[action.meta.arg] = true;
      })
      .addCase(fetchCmsUsers.fulfilled, (state, action) => {
        const { hostUid, userlist } = action.payload;
        state.cmsUsersLoading[hostUid] = false;
        state.cmsUsers[hostUid] = userlist;
      })
      .addCase(fetchCmsUsers.rejected, (state, action) => {
        state.cmsUsersLoading[action.meta.arg] = false;
        state.error = action.payload;
      })
      .addMatcher(
        (action) => action.type === 'host/loginHostsBatch/pending',
        (state) => {
          state.isBatchHostLogin = true;
          state.isLoggingIntoHost = true;
          state.loading = true;
        }
      )
      .addMatcher(
        (action) =>
          action.type === 'host/loginHostsBatch/fulfilled'
          || action.type === 'host/loginHostsBatch/rejected',
        (state) => {
          state.isBatchHostLogin = false;
          state.isLoggingIntoHost = false;
          state.loading = false;
        }
      )
      // A CMS user changed: any connected account's permissions may have.
      .addMatcher(
        (action) => [addCmsUser.fulfilled, updateCmsUser.fulfilled, deleteCmsUser.fulfilled].some((creator) => creator.match(action)),
        (state) => {
          state.cmsPermissions = {};
          state.cmsPermissionsReads = {};
        }
      )
      // CMS Users CRUD operations (all return the updated userlist)
      .addMatcher(
        (action) =>
          [addCmsUser.fulfilled, updateCmsUser.fulfilled, deleteCmsUser.fulfilled].some(
            (type) => action.type === type
          ),
        (state, action) => {
          const { hostUid, userlist } = action.payload;
          state.cmsUsers[hostUid] = userlist;
          state.loading = false;
        }
      )
      .addMatcher(
        (action) =>
          [addCmsUser.pending, updateCmsUser.pending, deleteCmsUser.pending].some(
            (type) => action.type === type
          ),
        (state) => {
          state.loading = true;
          state.error = null;
        }
      )
      .addMatcher(
        (action) =>
          [addCmsUser.rejected, updateCmsUser.rejected, deleteCmsUser.rejected].some(
            (type) => action.type === type
          ),
        (state, action) => {
          state.loading = false;
          state.error = action.payload;
        }
      );
  },
});

export const {
  openAddHostModal,
  closeAddHostModal,
  setSelectedHost,
  setHighlightedHost,
  setSelectedGroup,
  revokeHostLogin,
  openDeleteHostModal,
  closeDeleteHostModal,
  openEditHostModal,
  closeEditHostModal,
  openCreateGroupModal,
  closeCreateGroupModal,
  openRenameGroupModal,
  closeRenameGroupModal,
  openDeleteGroupModal,
  closeDeleteGroupModal,
  openManageGroupMembersModal,
  closeManageGroupMembersModal,
  openServerVersionModal,
  closeServerVersionModal,
  setSuggestedHaNodes,
  setSuggestedHaGroupId,
  clearSuggestedHaNodes,
  setPendingHaMerge,
  clearPendingHaMerge,
  setHaClusterLinkNotice,
  clearHaClusterLinkNotice,
  queueHostAwaitingHaLogin,
  removeHostAwaitingHaLogin,
  openDiscoveryModal,
  closeDiscoveryModal,
  openImportExportModal,
  closeImportExportModal,
  setSkipAutoHostLogin,
  openChangePasswordModal,
  closeChangePasswordModal,
  clearHostError,
  openCmsUserManagementModal,
  closeCmsUserManagementModal,
  openEditCmsUserModal,
  closeEditCmsUserModal,
  openReconnectModal,
  closeReconnectModal,
  hostUnreachable,
  hostNotResponding,
  hostResponding,
  askHostPassword,
} = hostSlice.actions;

/**
 * HA merge / discovery / alias updates after loginToHost stores haInfo.
 *
 * Arg: a hostUid, or `{ hostUid, collect: true }`. In collect mode (bulk
 * logins) the HA modal it would have opened is NOT opened — its action is
 * returned as `followUp` ({ type: 'discovery'|'merge'|'clusterLink',
 * payload }) for the batch result to offer on demand instead. Every
 * non-modal side effect (markGroupHa, the awaiting-first-login bookkeeping,
 * the cluster-linked sessionStorage key) runs the same in both modes, so
 * nothing is left pending to pop a modal later.
 */
export const processHaLoginSideEffects = createAsyncThunk(
  'host/processHaLoginSideEffects',
  async (arg, { dispatch, getState }) => {
    const hostUid = typeof arg === 'string' ? arg : arg?.hostUid;
    const collect = typeof arg === 'object' && !!arg?.collect;
    let followUp = null;
    const show = (type, action) => {
      if (collect) followUp = { type, payload: action.payload };
      else dispatch(action);
    };
    const state = getState().host;
    const response = state.haInfo[hostUid];
    if (!response) return { hostUid, followUp };

    const hosts = state.hosts;
    const awaitingFirstHaLogin = state.hostsAwaitingHaLogin.includes(hostUid);
    const isHa = response.isHA === true || String(response.isHA).toLowerCase() === 'true';
    let showedHaModal = false;

    if (isHa) {
      await dispatch(markGroupHa({ hostUid })).unwrap().catch(() => undefined);
    }

    if (isHa && response.haNodes?.length > 0) {
      const hostGroups = getState().host.hostGroups;
      const undiscovered = findUndiscoveredHaPeers(hosts, response.haNodes);

      if (undiscovered.length > 0) {
        const hostState = getState().host;
        const staleDiscoveryOpen =
          hostState.isDiscoveryModalOpen
          && findUndiscoveredHaPeers(hosts, hostState.suggestedHaNodes).length === 0;
        if (staleDiscoveryOpen) {
          dispatch(hostSlice.actions.clearSuggestedHaNodes());
        }
        if (awaitingFirstHaLogin && !getState().host.isDiscoveryModalOpen) {
          show('discovery', hostSlice.actions.setSuggestedHaNodes({
            nodes: undiscovered,
            groupId: findGroupIdForHost(hostGroups, hostUid),
            anchorHostUid: hostUid,
          }));
          showedHaModal = true;
        }
      }

      if (!showedHaModal && !getState().host.isHaMergeModalOpen) {
        const mergePlan = findHaPeersNeedingMerge(hostGroups, response.haNodes, hostUid);
        if (mergePlan) {
          show('merge', hostSlice.actions.setPendingHaMerge(mergePlan));
          showedHaModal = true;
        }
      }

      if (!showedHaModal && !getState().host.isHaClusterLinkModalOpen) {
        const sameGroupPeers = findRegisteredHaPeersInSameGroup(hostGroups, response.haNodes, hostUid);
        const noticeKey = `ha_cluster_linked_${hostUid}`;
        let alreadyNoticed = false;
        try {
          alreadyNoticed = sessionStorage.getItem(noticeKey) === '1';
        } catch {
          // ignore
        }
        if (sameGroupPeers.length > 0 && !alreadyNoticed) {
          const targetGroupId = findGroupIdForHost(hostGroups, hostUid);
          show('clusterLink', hostSlice.actions.setHaClusterLinkNotice({
            anchorHostUid: hostUid,
            targetGroupId,
            targetGroupName: hostGroups[targetGroupId]?.name || getCM(getStoredLocale()).groupLabel,
            peers: sameGroupPeers,
          }));
          try {
            sessionStorage.setItem(noticeKey, '1');
          } catch {
            // ignore
          }
        }
      }
    }

    if (awaitingFirstHaLogin) {
      dispatch(hostSlice.actions.removeHostAwaitingHaLogin(hostUid));
    }

    // Deliberately does NOT append "(master)" to the host's real, persisted
    // alias anymore. It used to, via editHost — but a user-typed alias can
    // itself contain "(master)"/"(slave)"/"(replica)" (e.g. "cglee1_(master)"),
    // and there is no way to tell that apart from this auto-appended tag once
    // it's baked into the same alias string. HA role display now comes
    // entirely from live `haInfo` (see inferHaNodeType) instead of mutating
    // stored data to carry that information.

    return { hostUid, followUp };
  }
);

/**
 * Opens, on demand, an HA modal a collect-mode login deferred (see
 * processHaLoginSideEffects). With `hostState` (the current state.host) the
 * follow-up is first re-based on the CURRENT groups, since a follow-up the
 * user opened earlier may already have moved hosts: a merge plan is
 * recomputed (null once the hosts share a group — otherwise two hosts'
 * opposite plans, run in turn, would split them again), and discovery /
 * cluster-link take the anchor host's current group. null = nothing to open.
 */
export const haFollowUpAction = (followUp, hostState) => {
  if (!followUp) return null;
  const { type, payload } = followUp;
  const anchorHostUid = payload?.anchorHostUid;
  if (hostState && anchorHostUid) {
    const { hostGroups } = hostState;
    if (type === 'merge') {
      const plan = findHaPeersNeedingMerge(hostGroups, hostState.haInfo?.[anchorHostUid]?.haNodes, anchorHostUid);
      return plan ? hostSlice.actions.setPendingHaMerge(plan) : null;
    }
    const groupId = findGroupIdForHost(hostGroups, anchorHostUid) ?? payload.groupId ?? null;
    if (type === 'discovery') {
      return hostSlice.actions.setSuggestedHaNodes({ ...payload, groupId });
    }
    if (type === 'clusterLink') {
      return hostSlice.actions.setHaClusterLinkNotice({
        ...payload,
        targetGroupId: groupId,
        targetGroupName: hostGroups?.[groupId]?.name || payload.targetGroupName,
      });
    }
  }
  const creator = {
    discovery: hostSlice.actions.setSuggestedHaNodes,
    merge: hostSlice.actions.setPendingHaMerge,
    clusterLink: hostSlice.actions.setHaClusterLinkNotice,
  }[type];
  return creator ? creator(payload) : null;
};

/** Login + HA side effects — use instead of bare loginToHost for user-initiated logins. */
export const loginToHostWithSideEffects = createAsyncThunk(
  'host/loginToHostWithSideEffects',
  async (arg, { dispatch, rejectWithValue }) => {
    const hostUid = loginHostUid(arg);
    try {
      await dispatch(loginToHost(arg)).unwrap();
      await dispatch(processHaLoginSideEffects(hostUid)).unwrap();
      return hostUid;
    } catch (err) {
      return rejectWithValue(err);
    }
  }
);

/**
 * CMS-login for multiple hosts (sequential), then HA side effects per
 * successful login in collect mode — no HA modal opens mid-batch; each
 * host's deferred one comes back in `results[].followUp` for the single
 * consolidated result dialog (see hostLoginReport.js).
 *
 * `results`: one entry per requested host — `{ uid, name, status:
 * 'connected'|'failed'|'skipped', reason?, followUp? }` ('skipped' = was
 * already connected). `failed` keeps its `{ name, reason }` shape.
 */
export const loginHostsBatch = createAsyncThunk(
  'host/loginHostsBatch',
  async (hostUids, { dispatch, getState }) => {
    const nameOf = (uid) => {
      const host = getState().host.hosts.find((h) => h.uid === uid);
      return host?.alias || host?.id || uid;
    };
    const requested = (hostUids || []).filter(Boolean);
    const alreadyAuthorized = new Set(getState().host.authorizedHosts);
    const pending = requested.filter((uid) => !alreadyAuthorized.has(uid));
    const results = requested.map((uid) => ({
      uid,
      name: nameOf(uid),
      status: alreadyAuthorized.has(uid) ? 'skipped' : 'pending',
    }));
    const byUid = new Map(results.map((r) => [r.uid, r]));
    const failed = [];
    let successCount = 0;

    for (const uid of pending) {
      try {
        await dispatch(loginToHost(uid)).unwrap();
        byUid.get(uid).status = 'connected';
        successCount += 1;
      } catch (err) {
        const reason = typeof err === 'string' ? err : (err?.message || String(err));
        Object.assign(byUid.get(uid), { status: 'failed', reason });
        failed.push({ name: nameOf(uid), reason });
      }
    }

    for (const r of results) {
      if (r.status !== 'connected') continue;
      const out = await dispatch(processHaLoginSideEffects({ hostUid: r.uid, collect: true }))
        .unwrap().catch(() => null);
      if (out?.followUp) r.followUp = out.followUp;
    }

    return { successCount, failed, attempted: pending.length, results };
  }
);

import { registerLoginToHost } from '../../api/apiClient';
import { failureText, requestErrorText } from '../../infrastructure/errors/serverErrorText';

registerLoginToHost((hostUid) => {
  return import('../../app/store').then(({ store }) => {
    return store.dispatch(loginToHost(hostUid)).unwrap();
  });
});

export default hostSlice.reducer;
