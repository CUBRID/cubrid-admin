import { createSlice } from '@reduxjs/toolkit';

// POC (HA group restart): its window and the run it started, as haAddNodesSlice for the node add.
// session: { hostUid, seq, resumeUuid? } while the window is open (resumeUuid: a run found going on when the
// app opened).
// running: { hostUid, uuid } while its run (or its undo) goes on; changes are refused meanwhile.
// minimized: the window put aside during the run (a bar at the bottom brings it back).
// nodeHostUid: the host whose one-node HA restart window is open (HaNodeRestartModal), or null.
const initialState = { session: null, running: null, minimized: false, seq: 0, nodeHostUid: null };

const haRestartSlice = createSlice({
  name: 'haRestart',
  initialState,
  reducers: {
    // While a run goes on, its own window opens again instead of a new one. The window already open for the
    // same host stays as it is (the logins typed are kept); another host starts anew.
    openHaRestart(state, action) {
      state.minimized = false;
      if (state.session && state.running) return;
      const { hostUid } = action.payload;
      if (state.session && state.session.hostUid === hostUid && !state.session.resumeUuid) return;
      state.seq += 1;
      state.session = { hostUid, seq: state.seq };
    },
    closeHaRestart(state) {
      if (!state.running) state.session = null;
    },
    minimizeHaRestart(state) {
      if (state.session && state.running) state.minimized = true;
    },
    haRestartRunResumed(state, action) {
      const { hostUid, uuid } = action.payload;
      state.running = { hostUid, uuid };
      state.seq += 1;
      state.session = { hostUid, seq: state.seq, resumeUuid: uuid };
      state.minimized = false;
    },
    openHaNodeRestart(state, action) {
      state.nodeHostUid = action.payload.hostUid;
    },
    closeHaNodeRestart(state) {
      state.nodeHostUid = null;
    },
    haRestartRunChanged(state, action) {
      state.running = action.payload ? { hostUid: action.payload.hostUid, uuid: action.payload.uuid } : null;
      if (!state.running) state.minimized = false;
    },
  },
});

export const { openHaRestart, closeHaRestart, minimizeHaRestart, haRestartRunResumed, haRestartRunChanged, openHaNodeRestart, closeHaNodeRestart } = haRestartSlice.actions;
export default haRestartSlice.reducer;
