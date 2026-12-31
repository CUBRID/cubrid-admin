import React, { useEffect, useRef, useState } from 'react';
import { useSelector, shallowEqual } from 'react-redux';
import { monitoringApi } from '../../monitoringApi';
import { dbKey } from '../../../database/dbKey';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Button } from '../../../../components/ds/foundation/Button';
import { useCM } from '../../../../constants/useCM';
import { useLatestRef } from '../../../../infrastructure/hooks/useLatestRef';
import { delayLevel, estimateDelays, lsaPage, pairKey, sectionRows } from './applyInfoCalc';

// A section of the host dashboard with the HA copy and apply state of this
// host's HA databases against each peer node (cubrid applyinfo -v, through CMS
// gethaapplyinfo all), as two tabs: apply (applyinfo) and copy (copyinfo).
// Only the databases logged in to are asked for; the others show "log in
// first". It reads at the dashboard's interval, only while the dashboard is in
// view, the next request after the last one ends, and again on a refresh the
// user asks for (refreshKey), after the one under way; paused, only on opening and on that refresh. Its height stays bounded:
// one table at a time with its rows in a box of their own, and one pair's
// details at a time below it.

const NONE = [];
const LEVEL_STYLE = { ok: '', warn: 'text-amber-600 font-medium', bad: 'text-rose-600 font-bold' };
const RESULT_STYLE = { ok: 'text-emerald-600', partial: 'text-amber-600', failed: 'text-rose-600', timeout: 'text-rose-600', not_run: 'text-slate-500' };
const cell = 'py-1.5 pr-3 align-top';
const sub = 'block text-12 text-slate-500';
const APPLY_SECTIONS = ['applied', 'replica', 'apply_delay'];
const COPY_SECTIONS = ['copied_active', 'copied_archive', 'active', 'copy_delay'];

const secText = (sec, W) => {
  if (sec === null || sec === undefined) return W.notYet;
  if (sec === Infinity) return W.stalled;
  return W.seconds(sec < 10 ? sec.toFixed(1) : Math.round(sec));
};
// No page count (not run, timed out, a replica's state only): nothing to estimate either.
const delayText = (delay, sec, W) => (delay?.delayed_log_page_count == null ? '-' : W.delay(delay.delayed_log_page_count, secText(sec, W)));

export default function HaReplicationSection({ hostUid, isTabActive, intervalSec, refreshKey = 0 }) {
  const CM = useCM();
  const W = CM.haApplyInfo;
  const haDbNames = useSelector((state) => state.database.haDbNamesByHost?.[hostUid] ?? NONE);
  const loggedIn = useSelector((state) => state.database.loggedInDatabases ?? NONE, shallowEqual);

  const [withReplicas, setWithReplicas] = useState(false);
  const [answer, setAnswer] = useState(null);
  // The databases the answer was asked for: one logged in to since is still being read.
  const [askedFor, setAskedFor] = useState(NONE);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState('apply');
  // The pair whose details show below the table, per tab.
  const [open, setOpen] = useState({ apply: null, copy: null });
  // The answer before this one, for the estimated delays (two answers apart).
  const prevRef = useRef(null);
  const [estimates, setEstimates] = useState({});
  // Reads at once for a refresh, unless a reading is under way (set by the reading effect while it runs).
  const readNowRef = useRef(null);
  const seenRefreshKey = useRef(refreshKey);

  const loggedDbs = haDbNames.filter((name) => loggedIn.includes(dbKey(hostUid, name)));
  const notLogged = haDbNames.filter((name) => !loggedIn.includes(dbKey(hostUid, name)));
  // What to ask for: read through a ref; askKey restarts the reading when it changes.
  const askKey = `${loggedDbs.join(',')}|${withReplicas}`;
  const askRef = useLatestRef({ dbNames: loggedDbs, includeReplicaPeers: withReplicas });
  // Every database logged out: nothing of the last answer is shown any longer (host line, master note, tables),
  // and no reading is left showing as under way.
  const noneLogged = loggedDbs.length === 0;
  const [wasNoneLogged, setWasNoneLogged] = useState(noneLogged);
  if (noneLogged !== wasNoneLogged) {
    setWasNoneLogged(noneLogged);
    if (noneLogged) {
      setAnswer(null);
      setAskedFor(NONE);
      setError(null);
      setEstimates({});
      setLoading(false);
    }
  }

  useEffect(() => {
    // The next answer after a logout of every database is not set against the one before it.
    if (askRef.current.dbNames.length === 0) prevRef.current = null;
    if (!isTabActive || askRef.current.dbNames.length === 0) return undefined;
    let stopped = false;
    let timer = null;
    let inFlight = false;
    // A refresh that came during a reading: one more reading once it ends (that one may have read the state before).
    let readAfter = false;
    // A reading still waiting (up to 300 s) when this one stops is ended, so two do not run at once in the browser
    // (the server still waits for the CMS answer); its answer, should it still come, is not used (stopped).
    const controller = new AbortController();
    async function read() {
      if (stopped) return;
      // Paused: the one reading on opening (or on a refresh) goes ahead, so no row is left being read.
      if (document.visibilityState !== 'visible' && intervalSec > 0) { again(); return; }
      setLoading(true);
      inFlight = true;
      try {
        const ask = askRef.current;
        const res = await monitoringApi.haApplyInfoAll(hostUid, ask, { signal: controller.signal });
        if (stopped) return;
        const prev = prevRef.current;
        const seconds = prev ? Number(res?.collected_at) - Number(prev.collected_at) : 0;
        const next = {};
        for (const db of res?.databases ?? []) {
          for (const peer of db.peers ?? []) {
            const before = prev?.databases?.find((d) => d.dbname === db.dbname)?.peers?.find((p) => p.node === peer.node);
            next[pairKey(db.dbname, peer.node)] = estimateDelays(before, peer, seconds);
          }
        }
        prevRef.current = res;
        setEstimates(next);
        setAnswer(res);
        setAskedFor(ask.dbNames);
        setError(null);
      } catch (err) {
        if (!stopped) setError(err?.response?.data?.message || err?.message || String(err));
      } finally {
        inFlight = false;
        if (!stopped) setLoading(false);
        if (readAfter) {
          readAfter = false;
          read();
        } else {
          again();
        }
      }
    }
    function again() {
      if (!stopped && intervalSec > 0) timer = setTimeout(read, intervalSec * 1000);
    }
    // A refresh while a reading is under way reads again once it ends, not alongside it.
    readNowRef.current = () => {
      if (inFlight) {
        readAfter = true;
        return;
      }
      clearTimeout(timer);
      read();
    };
    read();
    return () => {
      readNowRef.current = null;
      stopped = true;
      clearTimeout(timer);
      controller.abort();
      // The reading ended here does not end itself (stopped): "reading" goes with it.
      setLoading(false);
    };
  }, [hostUid, isTabActive, intervalSec, askKey, askRef]);

  useEffect(() => {
    if (refreshKey === seenRefreshKey.current) return;
    seenRefreshKey.current = refreshKey;
    readNowRef.current?.();
  }, [refreshKey]);

  if (haDbNames.length === 0) return null;

  const hostInfo = answer?.host ?? {};
  const byDb = Object.fromEntries((answer?.databases ?? []).map((d) => [d.dbname, d]));
  const toggle = (key) => setOpen((prev) => ({ ...prev, [tab]: prev[tab] === key ? null : key }));
  const columns = 5;

  // One database that has no pair to show: "log in first", not read by CMS, no peer, or not read yet.
  const dbRow = (dbname, text, tone) => (
    <tr key={dbname} className="border-t border-slate-200 dark:border-white/10" data-testid={`ha-repl-${tab}-db-${dbname}`}>
      <td className={`${cell} font-mono font-bold`}>{dbname}</td>
      <td className={`${cell} ${tone}`} colSpan={columns}>{text}</td>
    </tr>
  );

  const pairCells = (peer, key) => {
    const est = estimates[key] ?? { applySec: null, copySec: null };
    if (tab === 'apply') {
      const a = peer.applied;
      return (
        <>
          <td className={`${cell} font-mono whitespace-nowrap`}>{a ? W.counts(a.insert_count, a.update_count, a.delete_count, a.commit_count, a.fail_count) : '-'}</td>
          <td className={`${cell} ${LEVEL_STYLE[delayLevel(peer.apply_delay, est.applySec)]}`} data-testid={`ha-repl-apply-delay-${key}`}>
            {delayText(peer.apply_delay, est.applySec, W)}
          </td>
        </>
      );
    }
    return (
      <>
        <td className={cell}>
          <span className="font-mono whitespace-nowrap">{`${lsaPage(peer.copied_active?.eof_lsa) ?? '-'} / ${lsaPage(peer.active?.append_lsa) ?? '-'}`}</span>
          <span className={sub}>{peer.active?.ha_server_state ?? '-'}{peer.copied_active?.ha_file_status ? ` · ${peer.copied_active.ha_file_status}` : ''}</span>
        </td>
        <td className={`${cell} ${LEVEL_STYLE[delayLevel(peer.copy_delay, est.copySec)]}`} data-testid={`ha-repl-copy-delay-${key}`}>
          {delayText(peer.copy_delay, est.copySec, W)}
        </td>
      </>
    );
  };

  // What the peer's process does: applylogdb on the apply tab (applies: null when CMS could not tell, the
  // heartbeat list not read or the node's state not in it), copylogdb on the copy tab.
  const processLine = (peer) => {
    if (tab === 'copy') return `copylogdb ${peer.copylogdb?.state ?? '-'}`;
    const role = peer.applies === true ? W.applies : peer.applies === false ? W.reference : W.appliesUnknown;
    return (
      <>
        <span className={peer.applies === true ? 'text-emerald-600' : ''}>{role}</span>
        {` · applylogdb ${peer.applylogdb?.state ?? '-'}`}
      </>
    );
  };

  const rows = haDbNames.flatMap((dbname) => {
    if (notLogged.includes(dbname)) return [dbRow(dbname, W.loginFirst, 'text-amber-700 dark:text-amber-300')];
    // Logged in to since the answer was asked for: being read (the answer's entries and not_logged_in are older).
    if (answer && !askedFor.includes(dbname)) return [dbRow(dbname, W.reading, 'text-slate-500')];
    // Asked for, but not logged in to by the server's own check: nothing read.
    if (answer?.not_logged_in?.includes(dbname)) return [dbRow(dbname, W.loginFirst, 'text-amber-700 dark:text-amber-300')];
    const db = byDb[dbname];
    // Not read by CMS: not an HA database of this host (any longer), with CMS's reason otherwise.
    if (db?.skipped) {
      return [dbRow(dbname, db.skipped.reason === 'not_ha_db' ? W.notHaDb : W.notRead(db.skipped.message || db.skipped.reason || '-'), 'text-amber-700 dark:text-amber-300')];
    }
    const peers = db?.peers ?? [];
    // CMS gives every database asked for an entry, with no pair when it has no peer; none yet: the first reading.
    if (peers.length === 0) return [dbRow(dbname, db ? W.noPeers : W.reading, 'text-slate-500')];
    return peers.map((peer, i) => {
      const key = pairKey(dbname, peer.node);
      const isOpen = open[tab] === key;
      return (
        <tr key={key} className={`${i === 0 ? 'border-t border-slate-200 dark:border-white/10' : ''} ${isOpen ? 'bg-amber-500/5' : ''}`} data-testid={`ha-repl-${tab}-${key}`}>
          <td className={`${cell} font-mono font-bold`}>
            {i === 0 ? <>{dbname}{db?.server_state ? <span className={`${sub} font-sans font-normal`}>{db.server_state}</span> : null}</> : null}
          </td>
          <td className={cell}>
            <span className="font-mono">{peer.node}</span>
            <span className="text-slate-500"> {peer.node_state ?? ''}{peer.kind === 'replica' ? ` · ${W.replica}` : ''}</span>
            <span className={sub}>{processLine(peer)}</span>
          </td>
          {pairCells(peer, key)}
          <td className={`${cell} ${RESULT_STYLE[peer.result] ?? ''}`} data-testid={`ha-repl-${tab}-result-${key}`}>
            {peer.result}{peer.errors?.length ? ` (${peer.errors.length})` : ''}
            {/* the first error's cause at once; all of them in the details */}
            {peer.errors?.length ? <span className="block text-12">{W.errorCodes[peer.errors[0].code] ?? peer.errors[0].code}</span> : null}
          </td>
          <td className={`${cell} text-right`}>
            <Button size="sm" variant="ghost" onClick={() => toggle(key)} data-testid={`ha-repl-${tab}-toggle-${key}`}>{isOpen ? W.hide : W.details}</Button>
          </td>
        </tr>
      );
    });
  });

  // The open pair of this tab, when it is still in the answer and its database still logged in to.
  const openKey = open[tab];
  const openDb = openKey ? openKey.split('|')[0] : null;
  const openPeer = openKey && !notLogged.includes(openDb) ? (byDb[openDb]?.peers ?? []).find((p) => pairKey(openDb, p.node) === openKey) : null;
  const th = `${cell} sticky top-0 z-10 bg-white dark:bg-background-dark font-medium`;

  return (
    <section className="flex flex-col gap-2 p-3 rounded-xl border border-slate-200 dark:border-white/10 text-13" data-testid="ha-replication">
      <div className="flex items-center gap-x-4 gap-y-1 flex-wrap">
        <span className="font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider">{W.sectionTitle}</span>
        {answer && (
          <span className="text-slate-500" data-testid="ha-repl-host">
            {W.hostLine(hostInfo.current_node ?? '-', hostInfo.current_node_state ?? '-', hostInfo.heartbeat ?? '-')}
            {' · '}{W.collectedAt(answer.collected_at ? new Date(Number(answer.collected_at) * 1000).toLocaleTimeString() : '-', answer.elapsed_ms ?? '-')}
          </span>
        )}
        {loading && <span className="text-slate-500" data-testid="ha-repl-reading">{W.reading}</span>}
      </div>
      {hostInfo.current_node_state === 'master' && <span className="text-slate-500" data-testid="ha-repl-master-note">{W.masterNote}</span>}
      {error && <span className="text-rose-600" data-testid="ha-repl-error">{error}</span>}

      <div className="flex items-end gap-1 border-b border-slate-100 dark:border-white/[0.06]" role="tablist">
        {[['apply', W.applyTitle], ['copy', W.copyTitle]].map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            data-testid={`ha-repl-tab-${id}`}
            onClick={() => setTab(id)}
            className={`px-3 py-1.5 font-semibold border-b-2 -mb-px transition-colors ${tab === id
              ? 'border-amber-500 text-slate-900 dark:text-amber-500'
              : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'}`}
          >
            {label}
          </button>
        ))}
        <span className="ml-auto pb-1" data-testid="ha-repl-replicas">
          <Checkbox label={W.withReplicas} checked={withReplicas} onChange={(e) => setWithReplicas(e.target.checked)} />
        </span>
      </div>

      <div className="max-h-64 overflow-auto" data-testid="ha-repl-rows">
        <table className="w-full border-collapse" data-testid={`ha-repl-${tab}`}>
          <thead>
            <tr className="text-left text-slate-500">
              <th className={th}>{W.colDb}</th>
              <th className={th}>{W.colPeer}</th>
              <th className={th}>{tab === 'apply' ? W.colApplied : W.colCopyPos}</th>
              <th className={th}>{tab === 'apply' ? W.colApplyDelay : W.colCopyDelay}</th>
              <th className={th}>{W.colResult}</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody>{rows}</tbody>
        </table>
      </div>

      {openPeer && (
        <div data-testid={`ha-repl-${tab}-detail-${openKey}`}>
          <PairDetail key={openKey} title={`${openDb} · ${openPeer.node}`} peer={openPeer} W={W} sections={tab === 'apply' ? APPLY_SECTIONS : COPY_SECTIONS} />
        </div>
      )}
      <span className="text-12 text-slate-500" data-testid="ha-repl-legend">{W.legend}</span>
    </section>
  );
}

const SECTION_TITLE = (W) => ({
  applied: W.secApplied,
  replica: W.secReplica,
  apply_delay: W.colApplyDelay,
  copied_active: W.secCopied,
  copied_archive: W.secArchive,
  active: W.secActive,
  copy_delay: W.colCopyDelay,
});

/** A pair's -v values of the given sections, its errors, and the raw output on request. */
function PairDetail({ title, peer, W, sections }) {
  const [raw, setRaw] = useState(false);
  const titles = SECTION_TITLE(W);
  const shown = sections.filter((id) => peer[id]);
  return (
    <div className="flex flex-col gap-2 p-3 rounded bg-slate-50 dark:bg-white/5 max-h-56 overflow-auto">
      <span className="text-slate-500">
        <span className="font-mono font-bold text-slate-700 dark:text-slate-200">{title}</span>
        <span className="font-mono">{peer.copy_log_path ? ` · ${peer.copy_log_path}` : ''}{peer.elapsed_ms !== undefined ? ` · ${peer.elapsed_ms} ms` : ''}</span>
      </span>
      {(peer.errors ?? []).map((e, i) => (
        <span key={i} className="text-rose-600">{e.section} · {W.errorCodes[e.code] ?? e.code}: <span className="font-mono">{e.message}</span></span>
      ))}
      <div className="grid grid-cols-2 gap-3">
        {shown.map((id) => (
          <div key={id}>
            <span className="font-medium">{titles[id]}</span>
            <table className="border-collapse">
              <tbody>
                {sectionRows(peer[id]).map(([k, v]) => (
                  <tr key={k}><td className="pr-3 text-slate-500">{k}</td><td className="font-mono break-all">{v}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
      {Array.isArray(peer.unparsed) && peer.unparsed.length > 0 && (
        <span className="text-amber-700">{W.unparsed}: <span className="font-mono">{peer.unparsed.join(' | ')}</span></span>
      )}
      <div>
        <Button size="sm" variant="ghost" onClick={() => setRaw((v) => !v)} data-testid="ha-repl-raw-toggle">{raw ? W.rawHide : W.rawShow}</Button>
      </div>
      {raw && (
        <pre className="font-mono text-12 bg-slate-900 text-slate-100 p-3 rounded max-h-40 overflow-auto whitespace-pre-wrap" data-testid="ha-repl-raw">
          {peer.raw_stdout}{peer.raw_stderr ? `\n--- stderr ---\n${peer.raw_stderr}` : ''}
        </pre>
      )}
    </div>
  );
}
