import { useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { haRunResumed } from '../../haAddNodesSlice';

// How each kind of job (CMS's `job`) that goes on is opened: its window shows it.
export const HA_JOB_OPENERS = {
  add_nodes: (hostUid, uuid) => haRunResumed({ hostUid, uuid }),
};

/**
 * The way to open the job that runs on a host (lock_owner, with the hostUid of the host that refused for it), or
 * null when it cannot be opened here (one only starting has nothing to show yet).
 */
export function useHaJobOpener(openers = HA_JOB_OPENERS) {
  const dispatch = useDispatch();
  const hosts = useSelector((state) => state.host.hosts);
  return useCallback((owner) => {
    if (!owner?.uuid || owner.status !== 'running' || !openers[owner.job]) return null;
    const host = (hosts ?? []).find((h) => h.uid === owner.hostUid);
    if (!host) return null;
    return () => dispatch(openers[owner.job](host.uid, owner.uuid));
  }, [dispatch, hosts, openers]);
}
