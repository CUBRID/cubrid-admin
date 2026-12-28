import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import { isJobGone, isJobLive } from './haPocShared';

// The waits between the automatic re-asks after a status that could not be read (then only on request).
export const HINT_RETRY_MS = [5000, 15000, 30000];

// { hostUid: uuid }: one run per host.
const readHints = (key) => {
  try {
    const kept = JSON.parse(localStorage.getItem(key));
    if (!kept || typeof kept !== 'object' || Array.isArray(kept)) return {};
    return Object.fromEntries(Object.entries(kept).filter(([, uuid]) => typeof uuid === 'string' && uuid));
  } catch {
    return {};
  }
};
const writeHints = (key, hints) => {
  try {
    if (Object.keys(hints).length > 0) localStorage.setItem(key, JSON.stringify(hints));
    else localStorage.removeItem(key);
  } catch { /* storage unusable: a reload or another tab does not see the run */ }
};

/**
 * POC (HA node add job): the runs kept in this browser (`key` in localStorage:
 * { hostUid: uuid }, one per host), so that a reload, the app opened again, or another tab of it knows of a run that
 * may still go on. While one is kept and this tab watches none (`running` empty), it is told
 * (`pending`: the bar, one host at a time) until CMS says it ended; it is dropped only then, or when the tab that ran
 * it forgets it (a storage event). Its host must be one of this user's; its status is asked once that host is
 * connected: at mounting (a run going on then is shown: `onLive`), and again on request (`recheck`).
 * A status that cannot be read is asked again a few times (HINT_RETRY_MS), then only on request; the
 * run stays kept meanwhile. A run kept by another tab is offered (the bar), not opened by itself.
 * A run CMS no longer has (gone) is dropped like an ended one and told once (`onGone`, here only: the
 * other tabs drop it with the storage event). One found ended is given with its state (`onEnded`).
 */
export function useHaRunHint({ key, running, fetchStatus, onLive, onGone, onEnded }) {
  const hosts = useSelector((state) => state.host.hosts);
  const authorizedHosts = useSelector((state) => state.host.authorizedHosts);
  const [hints, setHints] = useState(() => readHints(key));
  // How the next status answer is taken: open the run when it goes on (at mounting, on request) or only keep it.
  const [ask, setAsk] = useState({ seq: 1, open: true });
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(0);
  // The ask last sent. Without a run kept at mounting, the mounting's ask is spent: a run this tab stops
  // watching later is not opened again by itself.
  const asked = useRef(Object.keys(hints).length > 0 ? 0 : 1);
  const toldGone = useRef(null);
  // Kept out of the status ask's dependencies: a new callback must not drop an answer on its way.
  const onGoneRef = useRef(onGone);
  useEffect(() => { onGoneRef.current = onGone; }, [onGone]);

  // Another tab started a run or forgot one: the same key, seen here at once. CMS is asked about it (that tab may
  // close before the run ends), only to keep or drop it: a run kept by another tab is not opened here.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key !== key && e.key !== null) return;
      setHints(readHints(key));
      setFailed(0);
      setAsk((prev) => ({ seq: prev.seq + 1, open: false }));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);

  const pendingHost = running ? undefined : (hosts ?? []).find((h) => hints[h.uid])?.uid;
  const pendingUuid = pendingHost ? hints[pendingHost] : undefined;
  const pending = useMemo(() => (pendingHost ? { hostUid: pendingHost, uuid: pendingUuid } : null), [pendingHost, pendingUuid]);
  const connected = Boolean(pending) && (authorizedHosts ?? []).includes(pending.hostUid);

  /** A host's run goes on (its uuid) or ended (null): kept for the other tabs and the next opening. */
  const remember = useCallback((hostUid, uuid) => {
    const next = { ...readHints(key) };
    if (uuid) next[hostUid] = uuid;
    else delete next[hostUid];
    writeHints(key, next);
    setHints(next);
    setFailed(0);
  }, [key]);

  /** Asks CMS again now; a run still going on is shown. */
  const recheck = useCallback(() => {
    setFailed(0);
    setAsk((prev) => ({ seq: prev.seq + 1, open: true }));
  }, []);

  useEffect(() => {
    if (!pending || !connected || asked.current === ask.seq) return undefined;
    const before = asked.current;
    asked.current = ask.seq;
    let cancelled = false;
    let answered = false;
    setChecking(true);
    const { hostUid, uuid } = pending;
    const open = ask.open;
    fetchStatus(hostUid, uuid, Number.MAX_SAFE_INTEGER)
      .then((status) => {
        if (cancelled) return;
        answered = true;
        setFailed(0);
        if (isJobGone(status) && toldGone.current !== uuid) {
          toldGone.current = uuid;
          onGoneRef.current?.({ hostUid, uuid });
        }
        if (isJobLive({ ...status, uuid })) {
          if (open) onLive({ hostUid, uuid });
          return;
        }
        onEnded?.(hostUid, { ...status, uuid });
        remember(hostUid, null);
        // Another host's kept run is asked about next, only to keep or drop it.
        setAsk((prev) => ({ seq: prev.seq + 1, open: false }));
      })
      .catch(() => {
        if (cancelled) return;
        answered = true;
        setFailed((n) => n + 1);
      })
      // Also when this ask was overtaken (the run shown, the hint gone): the button is free again.
      .finally(() => setChecking(false));
    // An ask dropped before its answer (the effect run again, as StrictMode does) is not spent: it is sent again.
    return () => {
      cancelled = true;
      if (!answered) asked.current = before;
    };
  }, [pending, connected, ask, fetchStatus, onLive, onEnded, remember]);

  // A status that could not be read: asked again after a while, a few times (the run stays kept).
  useEffect(() => {
    if (!failed || failed > HINT_RETRY_MS.length || !pending) return undefined;
    const timer = setTimeout(() => setAsk((prev) => ({ seq: prev.seq + 1, open: prev.open })), HINT_RETRY_MS[failed - 1]);
    return () => clearTimeout(timer);
  }, [failed, pending]);

  return { pending, checking, failed: failed > HINT_RETRY_MS.length, remember, recheck };
}
