import React, { useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Modal } from '../../../../components/ds/layout/Modal';
import { Button } from '../../../../components/ds/foundation/Button';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Spinner } from '../../../../components/ds/foundation/Spinner';
import { useCM } from '../../../../constants/useCM';
import { closeHaNodeRestart } from '../../haRestartSlice';
import { refreshHaInfo } from '../../hostSlice';
import { databaseApi } from '../../../database/databaseApi';
import { fetchDatabaseStartInfo } from '../../../database/databaseCoreSlice';
import { monitoringApi } from '../../../server/monitoringApi';

/** The node's role in a heartbeat list answer (its own entry in hanodelist, else currentnodestate), lower case; null if none. */
export function nodeRoleOf(hb) {
  const current = hb?.currentnode?.trim();
  const nodes = (Array.isArray(hb?.hanodelist) ? hb.hanodelist : []).flatMap((block) => (Array.isArray(block?.node) ? block.node : []));
  const own = current ? nodes.find((n) => n?.hostname === current)?.state : undefined;
  const role = String(own || hb?.currentnodestate || '').trim().toLowerCase();
  return role || null;
}

const stepErrors = (step) => (step?.failed ?? []).map((f) => f.error).filter(Boolean);

/**
 * Restart HA on one node (POST ha-node/restart): heartbeat stop, wait, start; the other nodes go on. The role is
 * read when the window opens; on the Master (or when it can't be read) the failover is agreed first. The server
 * reads the role again and refuses without the agreement, which this window then asks for.
 */
export default function HaNodeRestartModal() {
  const CM = useCM();
  const N = CM.haNodeRestart;
  const dispatch = useDispatch();
  const hostUid = useSelector((state) => state.haRestart?.nodeHostUid ?? null);
  const host = useSelector((state) => (state.host.hosts ?? []).find((h) => h.uid === hostUid));
  const [role, setRole] = useState(undefined); // undefined: reading; null: could not be read
  const [agreed, setAgreed] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!hostUid) return undefined;
    let gone = false;
    setRole(undefined);
    setAgreed(false);
    setResult(null);
    setError(null);
    monitoringApi.getHaHeartbeatList(hostUid, { nodesOnly: true })
      .then((hb) => { if (!gone) setRole(nodeRoleOf(hb)); })
      .catch(() => { if (!gone) setRole(null); });
    return () => { gone = true; };
  }, [hostUid]);

  if (!hostUid) return null;
  const hostName = host?.alias || host?.address || hostUid;
  const roleName = (r) => ({ master: CM.haAddSlave.roleMaster, slave: CM.haAddSlave.roleSlave, replica: CM.haAddSlave.roleReplica }[r] ?? (r && r !== 'unknown' ? r : N.roleUnknown));
  const needsAgreement = role !== undefined && (role === null || role === 'master');
  const done = result && !result.refused;
  const close = () => { if (!running) dispatch(closeHaNodeRestart()); };

  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await databaseApi.restartHaNode(hostUid, agreed);
      if (res?.refused === 'MASTER_NOT_AGREED') {
        setRole(res.role === 'unknown' ? null : res.role);
        setAgreed(false);
      }
      setResult(res);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || String(err));
    } finally {
      setRunning(false);
      if (hostUid) {
        dispatch(fetchDatabaseStartInfo(hostUid));
        dispatch(refreshHaInfo(hostUid));
      }
    }
  };

  const problems = done ? [
    ...stepErrors(result.stop).map((e) => `${N.step.stop}: ${e}`),
    ...stepErrors(result.start).map((e) => `${N.step.start}: ${e}`),
  ] : [];

  return (
    <Modal
      isOpen
      onClose={close}
      showCloseButton={!running}
      title={N.title(hostName)}
      icon="restart_alt"
      iconVariant="warning"
      testId="ha-node-restart"
      maxWidth="max-w-lg"
      footer={done ? (
        <Button variant="secondary" onClick={close} data-testid="ha-node-restart-close">{CM.close}</Button>
      ) : (
        <>
          <Button variant="secondary" onClick={close} disabled={running}>{CM.cancel}</Button>
          <Button
            variant="danger"
            onClick={run}
            loading={running}
            disabled={running || role === undefined || (needsAgreement && !agreed) || result?.refused === 'NOT_HA_NODE'}
            data-testid="ha-node-restart-run"
          >
            {N.run}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3 text-13">
        <span>{N.what}</span>
        <span className="text-slate-500">{N.notMasterKeys}</span>
        <span data-testid="ha-node-restart-role">{role === undefined ? N.roleReading : N.role(roleName(role))}</span>
        {needsAgreement && !done && (
          <div className="flex flex-col gap-2 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10" data-testid="ha-node-restart-failover">
            {result?.refused === 'MASTER_NOT_AGREED' && <span className="font-semibold">{N.nowMaster}</span>}
            <span>{role === 'master' ? N.masterWarn : N.unknownWarn}</span>
            <Checkbox label={N.agree} checked={agreed} onChange={(e) => setAgreed(e.target.checked)} disabled={running} data-testid="ha-node-restart-agree" />
          </div>
        )}
        {running && <span className="flex items-center gap-2" data-testid="ha-node-restart-running"><Spinner size="sm" />{N.running}</span>}
        {result?.refused === 'NOT_HA_NODE' && <span className="text-rose-600" data-testid="ha-node-restart-not-ha">{N.notHaNode}</span>}
        {done && result.stopNotFinished && <span className="text-rose-600" data-testid="ha-node-restart-stop-not-finished">{N.stopNotFinished}</span>}
        {done && !result.stopNotFinished && problems.length === 0 && (
          <span className="text-emerald-600" data-testid="ha-node-restart-done">{N.done(roleName(result.role), roleName(result.roleAfter))}</span>
        )}
        {problems.length > 0 && (
          <div className="flex flex-col gap-1 text-rose-600" data-testid="ha-node-restart-problems">
            <span className="font-semibold">{N.failed}</span>
            {problems.map((p) => <span key={p}>{p}</span>)}
          </div>
        )}
        {error && <span className="text-rose-600" data-testid="ha-node-restart-error">{error}</span>}
      </div>
    </Modal>
  );
}
