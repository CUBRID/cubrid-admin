import { useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { haRunResumed, openHaAddNodes } from '../../haAddNodesSlice';
// Disabled for this release: the HA group restart window is not opened.
// import { haRestartRunResumed, openHaRestart } from '../../haRestartSlice';

// How each kind of job (CMS's `job`) is opened: going on, its window shows it (and locks); stopped, the window of its host
// lists it with the other unfinished runs.
export const HA_JOB_OPENERS = {
  add_nodes: (live, hostUid, uuid) => (live ? haRunResumed({ hostUid, uuid }) : openHaAddNodes(hostUid)),
  // Disabled for this release: a group restart job is named where it holds the group, with no way to open it.
  // restart: (live, hostUid, uuid) => (live ? haRestartRunResumed({ hostUid, uuid }) : openHaRestart({ hostUid })),
};

/**
 * The way to open the job that holds a group (lock_owner: { hostUid } from NCA's guard, or { host } from
 * CMS, matched to one of this user's hosts by address or name), or null when it cannot be opened here.
 */
export function useHaJobOpener(openers = HA_JOB_OPENERS) {
  const dispatch = useDispatch();
  const hosts = useSelector((state) => state.host.hosts);
  return useCallback((owner) => {
    if (!owner?.uuid || !openers[owner.job]) return null;
    const list = hosts ?? [];
    const host = list.find((h) => h.uid === owner.hostUid) ?? list.find((h) => owner.host && (h.address === owner.host || h.alias === owner.host));
    if (!host) return null;
    return () => dispatch(openers[owner.job](owner.status === 'running', host.uid, owner.uuid));
  }, [dispatch, hosts, openers]);
}
