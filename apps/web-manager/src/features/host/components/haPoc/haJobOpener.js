import { useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { haRunResumed, openHaAddNodes } from '../../haAddNodesSlice';

// How each kind of job (CMS's `job`) is opened: going on, its window shows it; stopped, the window of its host
// lists it with the other unfinished runs.
export const HA_JOB_OPENERS = {
  add_nodes: (live, hostUid, uuid) => (live ? haRunResumed({ hostUid, uuid }) : openHaAddNodes(hostUid)),
};

/**
 * The way to open the job that runs on a host (lock_owner, with the hostUid of the host that refused for it), or
 * null when it cannot be opened here.
 */
export function useHaJobOpener(openers = HA_JOB_OPENERS) {
  const dispatch = useDispatch();
  const hosts = useSelector((state) => state.host.hosts);
  return useCallback((owner) => {
    if (!owner?.uuid || !openers[owner.job]) return null;
    const host = (hosts ?? []).find((h) => h.uid === owner.hostUid);
    if (!host) return null;
    return () => dispatch(openers[owner.job](owner.status === 'running', host.uid, owner.uuid));
  }, [dispatch, hosts, openers]);
}
