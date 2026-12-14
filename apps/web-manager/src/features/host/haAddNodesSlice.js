import { createSlice } from '@reduxjs/toolkit';

// POC (HA node add): the wizard's window and the run it started.
// session: { hostUid, seq, resumeUuid? } while the window is open (seq: a new wizard per opening;
// resumeUuid: a run found going on when the app opened, which the wizard shows).
// running: { hostUid, uuid } while its run (or the run's undo) goes on; changes are refused meanwhile.
// minimized: the window put aside during the run (a bar at the bottom brings it back); the app can be read meanwhile.
const initialState = { session: null, running: null, minimized: false, seq: 0 };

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
    closeHaAddNodes(state) {
      if (!state.running) state.session = null;
    },
    // Only a run's window is put aside (one without a run closes instead).
    minimizeHaAddNodes(state) {
      if (state.session && state.running) state.minimized = true;
    },
    // A run found going on when the app opened ({ hostUid, uuid }): locked at once, and its window shows it.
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
});

export const { openHaAddNodes, closeHaAddNodes, minimizeHaAddNodes, haRunChanged, haRunResumed } = haAddNodesSlice.actions;
export default haAddNodesSlice.reducer;
