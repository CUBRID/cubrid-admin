import { useEffect, useRef } from 'react';
import { hostApi } from '../../hostApi';
import { causeOnlyText, isJobLive } from './haPocShared';

const POLL_MS = 1000;
// What this screen keeps on a job itself; every other field is CMS's and comes from its latest answer only (CMS leaves
// a field out once it no longer holds, e.g. waiting_for after the wait, rollback_not_started after a rollback started).
const OWN_FIELDS = ['requestError', 'registryError'];
const ownFields = (job) => Object.fromEntries(OWN_FIELDS.filter((k) => job[k] !== undefined).map((k) => [k, job[k]]));

/**
 * Polls a job (plan or run) for its state, its steps, the plan and the log
 * after `offset` while it is live. `job` is the caller's state: { uuid,
 * job_status, phase, steps, log, offset, ... }; each answer takes the place of CMS's fields in it (the log is added
 * to, and the screen's own fields stay).
 * A failed poll is counted (pollFailures, pollError) until one succeeds again.
 * One status request at a time: the next is sent POLL_MS after the last one
 * was answered, so the answers are taken in order. A job shown with its log
 * already read (opened again) is read on from its `offset`.
 */
export function useHaJobPolling(hostUid, job, setJob) {
  const live = isJobLive(job);
  const uuid = job?.uuid;
  // Where the log read so far ends, taken when polling starts (not a dependency: it moves with every answer).
  const readTo = useRef(0);
  readTo.current = job?.log ? Number(job.offset) || 0 : 0;
  useEffect(() => {
    if (!live || !uuid) return undefined;
    let stopped = false;
    let offset = readTo.current;
    let timer;
    const poll = async () => {
      try {
        const res = await hostApi.haAddNodesStatus(hostUid, uuid, offset);
        if (stopped) return;
        if (res) {
          const chunk = typeof res.output === 'string' ? res.output : '';
          const next = Number(res.next_offset);
          // CMS's log is shorter than what was read: it started again, so the log kept here starts again too.
          const restarted = Number.isFinite(next) && next < offset;
          offset = restarted ? 0 : (Number.isFinite(next) ? next : offset + chunk.length);
          setJob((prev) => (prev?.uuid === uuid
            ? {
              ...ownFields(prev),
              ...res,
              uuid,
              steps: Array.isArray(res.steps) ? res.steps : prev.steps,
              log: restarted ? '' : prev.log + chunk,
              offset,
              pollFailures: 0,
              pollError: null,
            }
            : prev));
        }
      } catch (err) {
        if (stopped) return;
        setJob((prev) => (prev?.uuid === uuid
          ? { ...prev, pollFailures: (prev.pollFailures || 0) + 1, pollError: causeOnlyText(err) }
          : prev));
      }
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [live, uuid, hostUid, setJob]);
}
