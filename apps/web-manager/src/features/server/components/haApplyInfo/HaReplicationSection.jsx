import React, { Fragment, useEffect, useRef, useState } from 'react';
import { useSelector, shallowEqual } from 'react-redux';
import { monitoringApi } from '../../monitoringApi';
import { dbKey } from '../../../database/dbKey';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Button } from '../../../../components/ds/foundation/Button';
import { useCM } from '../../../../constants/useCM';
import { useLatestRef } from '../../../../infrastructure/hooks/useLatestRef';
import { delayLevel, estimateDelays, lsaPage, pairKey, sectionRows } from './applyInfoCalc';

// POC (HA applyinfo): a section of the host dashboard with the HA copy and
// apply state of this host's HA databases against each peer node (cubrid
// applyinfo -v, through CMS gethaapplyinfo all), in two tables: apply
// (applyinfo) and copy (copyinfo). Only the databases logged in to are asked
// for; the others show "log in first". It reads at the dashboard's interval,
// only while the dashboard is in view, the next request after the last one ends.

const NONE = [];
const LEVEL_STYLE = { ok: '', warn: 'text-amber-600 font-medium', bad: 'text-rose-600 font-bold' };
const RESULT_STYLE = { ok: 'text-emerald-600', partial: 'text-amber-600', failed: 'text-rose-600', timeout: 'text-rose-600', not_run: 'text-slate-500' };
const cell = 'py-1 pr-4 align-top whitespace-nowrap';
const APPLY_SECTIONS = ['applied', 'replica', 'apply_delay'];
const COPY_SECTIONS = ['copied_active', 'copied_archive', 'active', 'copy_delay'];

const secText = (sec, W) => {
  if (sec === null || sec === undefined) return W.notYet;
  if (sec === Infinity) return W.stalled;
  return W.seconds(sec < 10 ? sec.toFixed(1) : Math.round(sec));
};

export default function HaReplicationSection({ hostUid, isTabActive, intervalSec }) {
  const CM = useCM();
  const W = CM.haApplyInfo;
  const haDbNames = useSelector((state) => state.database.haDbNamesByHost?.[hostUid] ?? NONE);
  const loggedIn = useSelector((state) => state.database.loggedInDatabases ?? NONE, shallowEqual);

  const [withReplicas, setWithReplicas] = useState(false);
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState({});
  // The answer before this one, for the estimated delays (two answers apart).
  const prevRef = useRef(null);
  const [estimates, setEstimates] = useState({});

  const loggedDbs = haDbNames.filter((name) => loggedIn.includes(dbKey(hostUid, name)));
  const notLogged = haDbNames.filter((name) => !loggedIn.includes(dbKey(hostUid, name)));
  // What to ask for: read through a ref; askKey restarts the reading when it changes.
  const askKey = `${loggedDbs.join(',')}|${withReplicas}`;
  const askRef = useLatestRef({ dbNames: loggedDbs, includeReplicaPeers: withReplicas });

  useEffect(() => {
    if (!isTabActive || askRef.current.dbNames.length === 0) return undefined;
    let stopped = false;
    let timer = null;
    // A reading still waiting (up to 300 s) when this one stops is ended, so two do not run at once in the browser
    // (the server still waits for the CMS answer); its answer, should it still come, is not used (stopped).
    const controller = new AbortController();
    async function read() {
      if (stopped) return;
      if (document.visibilityState !== 'visible') { again(); return; }
      setLoading(true);
      try {
        const res = await monitoringApi.haApplyInfoAll(hostUid, askRef.current, { signal: controller.signal });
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
        setError(null);
      } catch (err) {
        if (!stopped) setError(err?.response?.data?.message || err?.message || String(err));
      } finally {
        if (!stopped) setLoading(false);
        again();
      }
    }
    function again() {
      if (!stopped && intervalSec > 0) timer = setTimeout(read, intervalSec * 1000);
    }
    read();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [hostUid, isTabActive, intervalSec, askKey, askRef]);

  if (haDbNames.length === 0) return null;

  const hostInfo = answer?.host ?? {};
  const byDb = Object.fromEntries((answer?.databases ?? []).map((d) => [d.dbname, d]));
  const toggle = (key) => setOpen((prev) => ({ ...prev, [key]: !prev[key] }));

  // The rows of one table: per database, its peers; a database not logged in to is one "log in first" row.
  const rows = (kind, columns, renderPair) => haDbNames.map((dbname) => {
    if (notLogged.includes(dbname)) {
      return (
        <tr key={dbname} className="border-t border-slate-200 dark:border-white/10" data-testid={`ha-repl-${kind}-db-${dbname}`}>
          <td className={`${cell} font-mono font-bold`}>{dbname}</td>
          <td className={`${cell} text-amber-700 dark:text-amber-300`} colSpan={columns}>{W.loginFirst}</td>
        </tr>
      );
    }
    const db = byDb[dbname];
    // Not read by CMS: not an HA database of this host (any longer), with CMS's reason otherwise.
    if (db?.skipped) {
      return (
        <tr key={dbname} className="border-t border-slate-200 dark:border-white/10" data-testid={`ha-repl-${kind}-db-${dbname}`}>
          <td className={`${cell} font-mono font-bold`}>{dbname}</td>
          <td className={`${cell} text-amber-700 dark:text-amber-300`} colSpan={columns}>
            {db.skipped.reason === 'not_ha_db' ? W.notHaDb : W.notRead(db.skipped.message || db.skipped.reason || '-')}
          </td>
        </tr>
      );
    }
    const peers = db?.peers ?? [];
    if (peers.length === 0) {
      return (
        <tr key={dbname} className="border-t border-slate-200 dark:border-white/10" data-testid={`ha-repl-${kind}-db-${dbname}`}>
          <td className={`${cell} font-mono font-bold`}>{dbname}</td>
          <td className={`${cell} text-slate-500`} colSpan={columns}>{answer ? W.noPeers : W.reading}</td>
        </tr>
      );
    }
    return peers.map((peer, i) => {
      const key = pairKey(dbname, peer.node);
      const openKey = `${kind}|${key}`;
      return (
        <Fragment key={openKey}>
          <tr className={i === 0 ? 'border-t border-slate-200 dark:border-white/10' : ''} data-testid={`ha-repl-${kind}-${key}`}>
            <td className={`${cell} font-mono font-bold`}>{i === 0 ? `${dbname}${db?.server_state ? ` (${db.server_state})` : ''}` : ''}</td>
            <td className={cell}>
              <span className="font-mono">{peer.node}</span>
              <span className="text-slate-500"> {peer.node_state}{peer.kind === 'replica' ? ` · ${W.replica}` : ''}</span>
            </td>
            {renderPair(peer, key)}
            <td className={`${cell} ${RESULT_STYLE[peer.result] ?? ''}`} data-testid={`ha-repl-${kind}-result-${key}`}>
              {peer.result}{peer.errors?.length ? ` (${peer.errors.length})` : ''}
              {/* the first error's cause at once; the rest when the row is opened */}
              {peer.errors?.length ? <span className="block text-12">{W.errorCodes[peer.errors[0].code] ?? peer.errors[0].code}</span> : null}
            </td>
            <td className={cell}>
              <Button size="sm" variant="ghost" onClick={() => toggle(openKey)}>{open[openKey] ? W.hide : W.details}</Button>
            </td>
          </tr>
          {open[openKey] && (
            <tr data-testid={`ha-repl-${kind}-detail-${key}`}>
              <td />
              <td colSpan={columns} className="pb-3">
                <PairDetail peer={peer} W={W} sections={kind === 'apply' ? APPLY_SECTIONS : COPY_SECTIONS} />
              </td>
            </tr>
          )}
        </Fragment>
      );
    });
  });

  return (
    <section className="flex flex-col gap-3 p-3 rounded-xl border border-slate-200 dark:border-white/10 text-13" data-testid="ha-replication">
      <div className="flex items-center gap-4 flex-wrap">
        <span className="font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wider">{W.sectionTitle}</span>
        {answer && (
          <span className="text-slate-500" data-testid="ha-repl-host">
            {W.hostLine(hostInfo.current_node ?? '-', hostInfo.current_node_state ?? '-', hostInfo.heartbeat ?? '-')}
            {' · '}{W.collectedAt(answer.collected_at ? new Date(Number(answer.collected_at) * 1000).toLocaleTimeString() : '-', answer.elapsed_ms ?? '-')}
          </span>
        )}
        {loading && <span className="text-slate-500">{W.reading}</span>}
        <span className="ml-auto"><Checkbox label={W.withReplicas} checked={withReplicas} onChange={(e) => setWithReplicas(e.target.checked)} /></span>
      </div>
      {hostInfo.current_node_state === 'master' && <span className="text-slate-500">{W.masterNote}</span>}
      {error && <span className="text-rose-600">{error}</span>}

      <span className="font-medium">{W.applyTitle}</span>
      <table className="border-collapse" data-testid="ha-repl-apply">
        <thead>
          <tr className="text-left text-slate-500">
            <th className={cell}>{W.colDb}</th>
            <th className={cell}>{W.colPeer}</th>
            <th className={cell}>{W.colApplying}</th>
            <th className={cell}>{W.colApplied}</th>
            <th className={cell}>{W.colApplyDelay}</th>
            <th className={cell}>{W.colAppliedPos}</th>
            <th className={cell}>{W.colResult}</th>
            <th className={cell} />
          </tr>
        </thead>
        <tbody>
          {rows('apply', 6, (peer, key) => {
            const a = peer.applied;
            const est = estimates[key] ?? { applySec: null };
            return (
              <>
                <td className={cell}>
                  {peer.applies ? <span className="text-emerald-600">{W.applies}</span> : <span className="text-slate-400">{W.reference}</span>}
                  <span className="text-slate-500"> · {peer.applylogdb?.state ?? '-'}</span>
                </td>
                <td className={`${cell} font-mono`}>{a ? W.counts(a.insert_count, a.update_count, a.delete_count, a.commit_count, a.fail_count) : '-'}</td>
                <td className={`${cell} ${LEVEL_STYLE[delayLevel(peer.apply_delay, est.applySec)]}`} data-testid={`ha-repl-apply-delay-${key}`}>
                  {W.delay(peer.apply_delay?.delayed_log_page_count ?? '-', secText(est.applySec, W))}
                </td>
                <td className={`${cell} font-mono`}>{a?.last_committed_lsa ?? '-'}</td>
              </>
            );
          })}
        </tbody>
      </table>

      <span className="font-medium">{W.copyTitle}</span>
      <table className="border-collapse" data-testid="ha-repl-copy">
        <thead>
          <tr className="text-left text-slate-500">
            <th className={cell}>{W.colDb}</th>
            <th className={cell}>{W.colPeer}</th>
            <th className={cell}>{W.colCopying}</th>
            <th className={cell}>{W.colCopyDelay}</th>
            <th className={cell}>{W.colCopyPos}</th>
            <th className={cell}>{W.colPeerState}</th>
            <th className={cell}>{W.colResult}</th>
            <th className={cell} />
          </tr>
        </thead>
        <tbody>
          {rows('copy', 6, (peer, key) => {
            const est = estimates[key] ?? { copySec: null };
            return (
              <>
                <td className={cell}>{peer.copylogdb ? `${peer.copylogdb.state ?? '-'}${peer.copylogdb.mode ? ` · ${peer.copylogdb.mode}` : ''}` : '-'}</td>
                <td className={`${cell} ${LEVEL_STYLE[delayLevel(peer.copy_delay, est.copySec)]}`} data-testid={`ha-repl-copy-delay-${key}`}>
                  {W.delay(peer.copy_delay?.delayed_log_page_count ?? '-', secText(est.copySec, W))}
                </td>
                <td className={`${cell} font-mono`}>{`${lsaPage(peer.copied_active?.eof_lsa) ?? '-'} / ${lsaPage(peer.active?.append_lsa) ?? '-'}`}</td>
                <td className={cell}>{peer.active?.ha_server_state ?? '-'}{peer.copied_active?.ha_file_status ? ` · ${peer.copied_active.ha_file_status}` : ''}</td>
              </>
            );
          })}
        </tbody>
      </table>
      <span className="text-slate-500">{W.legend}</span>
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
function PairDetail({ peer, W, sections }) {
  const [raw, setRaw] = useState(false);
  const titles = SECTION_TITLE(W);
  const shown = sections.filter((id) => peer[id]);
  return (
    <div className="flex flex-col gap-2 p-3 rounded bg-slate-50 dark:bg-white/5">
      <span className="font-mono text-slate-500">{peer.copy_log_path}{peer.elapsed_ms !== undefined ? ` · ${peer.elapsed_ms} ms` : ''}</span>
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
        <Button size="sm" variant="ghost" onClick={() => setRaw((v) => !v)}>{raw ? W.rawHide : W.rawShow}</Button>
      </div>
      {raw && (
        <pre className="font-mono text-12 bg-slate-900 text-slate-100 p-3 rounded max-h-80 overflow-auto whitespace-pre-wrap" data-testid="ha-repl-raw">
          {peer.raw_stdout}{peer.raw_stderr ? `\n--- stderr ---\n${peer.raw_stderr}` : ''}
        </pre>
      )}
    </div>
  );
}
