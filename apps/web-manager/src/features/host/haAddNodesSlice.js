import { createSlice } from '@reduxjs/toolkit';

// POC (HA node add): the wizard's window and the run it started.
// session: { hostUid, seq, resumeUuid?, saved? } while the window is open (seq: a new wizard per opening;
// resumeUuid: a run found going on when the app opened, which the wizard shows; saved: the host's last ended job
// as this browser kept it, shown as its result).
// running: { hostUid, uuid } while its run (or the run's undo) goes on.
// minimized: the window put aside during the run (a bar at the bottom brings it back).
const initialState = { session: null, running: null, minimized: false, seq: 0 };

// The window and the watching of the run of a host that is no longer there for it; another host's stay.
const dropHost = (state, hostUid) => {
  if (state.session?.hostUid !== hostUid && state.running?.hostUid !== hostUid) return;
  state.session = null;
  state.running = null;
  state.minimized = false;
};

const haAddNodesSlice = createSlice({
  name: 'haAddNodes',
  initialState,
  reducers: {
    // While a run goes on, its own window opens again instead of a new one.
    openHaAddNodes(state, action) {
      state.minimized = false;
      if (state.session && state.running) return;
      state.seq += 1;
      state.session = { hostUid: state.running?.hostUid ?? action.payload, seq: state.seq };
    },
    // The host's last ended job, from the bar that tells of it (shown only while no window is open).
    openHaResult(state, action) {
      state.seq += 1;
      state.session = { hostUid: action.payload, seq: state.seq, saved: true };
      state.minimized = false;
    },
    closeHaAddNodes(state) {
      if (!state.running) state.session = null;
    },
    // Only a run's window is put aside (one without a run closes instead).
    minimizeHaAddNodes(state) {
      if (state.session && state.running) state.minimized = true;
    },
    // A run found going on when the app opened ({ hostUid, uuid }): its window shows it.
    haRunResumed(state, action) {
      const { hostUid, uuid } = action.payload;
      state.running = { hostUid, uuid };
      state.seq += 1;
      state.session = { hostUid, seq: state.seq, resumeUuid: uuid };
      state.minimized = false;
    },
    // { hostUid, uuid } when a run goes live, null when it ends.
    haRunChanged(state, action) {
      state.running = action.payload ? { hostUid: action.payload.hostUid, uuid: action.payload.uuid } : null;
      // An ended run shows its result.
      if (!state.running) state.minimized = false;
    },
  },
  extraReducers: (builder) => {
    // Its host disconnected by the user: the window and the watching of its run go (nothing is asked of that host
    // any more). A run kept in this browser is offered again by its bar once the host is connected again
    // (useHaRunHint). Not on host/revokeHostLogin: an expired host session revokes too, and logs in again by itself.
    builder.addCase('host/forgetHostSession/pending', (state, action) => dropHost(state, action.meta.arg));
    // Its host deleted: the same.
    builder.addCase('host/deleteHost/fulfilled', (state, action) => dropHost(state, action.payload.hostUid));
  },
});

export const { openHaAddNodes, openHaResult, closeHaAddNodes, minimizeHaAddNodes, haRunChanged, haRunResumed } = haAddNodesSlice.actions;
export default haAddNodesSlice.reducer;
