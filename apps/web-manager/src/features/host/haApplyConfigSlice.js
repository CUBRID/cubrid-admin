import { createSlice } from '@reduxjs/toolkit';

// POC (HA settings apply): its window and the run it started, as haAddNodesSlice for the node add.
// session: { hostUid, seq, saves, warnings, resumeUuid? } while the window is open (saves: [{ file, before,
// after }], each file as loaded and as saved, in the order saved; resumeUuid: a run found going on when the
// app opened).
// running: { hostUid, uuid } while its run (or its undo) goes on; changes are refused meanwhile.
// minimized: the window put aside during the run (a bar at the bottom brings it back).
const initialState = { session: null, running: null, minimized: false, seq: 0 };

const haApplyConfigSlice = createSlice({
  name: 'haApplyConfig',
  initialState,
  reducers: {
    // While a run goes on, its own window opens again instead of a new one. Another save on the host whose
    // window is open joins it (the logins typed stay; the plan is asked again); another host starts anew.
    openHaApplyConfig(state, action) {
      state.minimized = false;
      if (state.session && state.running) return;
      const { hostUid, file, saved = false, before = '', after = '', warnings = [] } = action.payload;
      const save = saved ? [{ file, before, after }] : [];
      if (state.session && state.session.hostUid === hostUid && !state.session.resumeUuid) {
        state.session.saves = [...(state.session.saves ?? []), ...save];
        if (saved) state.session.warnings = warnings;
        return;
      }
      state.seq += 1;
      state.session = { hostUid, seq: state.seq, saves: save, warnings };
    },
    closeHaApplyConfig(state) {
      if (!state.running) state.session = null;
    },
    minimizeHaApplyConfig(state) {
      if (state.session && state.running) state.minimized = true;
    },
    haApplyRunResumed(state, action) {
      const { hostUid, uuid } = action.payload;
      state.running = { hostUid, uuid };
      state.seq += 1;
      state.session = { hostUid, seq: state.seq, saves: [], warnings: [], resumeUuid: uuid };
      state.minimized = false;
    },
    haApplyRunChanged(state, action) {
      state.running = action.payload ? { hostUid: action.payload.hostUid, uuid: action.payload.uuid } : null;
      if (!state.running) state.minimized = false;
    },
  },
});

export const { openHaApplyConfig, closeHaApplyConfig, minimizeHaApplyConfig, haApplyRunResumed, haApplyRunChanged } = haApplyConfigSlice.actions;
export default haApplyConfigSlice.reducer;
