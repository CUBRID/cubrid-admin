import { createSlice } from '@reduxjs/toolkit';

// The one-node HA restart window (HaNodeRestartModal): nodeHostUid is the host whose window is open, or null.
const initialState = { nodeHostUid: null };

const haRestartSlice = createSlice({
  name: 'haRestart',
  initialState,
  reducers: {
    openHaNodeRestart(state, action) {
      state.nodeHostUid = action.payload.hostUid;
    },
    closeHaNodeRestart(state) {
      state.nodeHostUid = null;
    },
  },
});

export const { openHaNodeRestart, closeHaNodeRestart } = haRestartSlice.actions;
export default haRestartSlice.reducer;
