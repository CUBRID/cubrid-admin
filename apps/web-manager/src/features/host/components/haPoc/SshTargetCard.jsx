import React from 'react';
import { Input } from '../../../../components/ds/forms/Input';
import { Button } from '../../../../components/ds/foundation/Button';
import { isIpv4, sshCheckFailed } from './haPocShared';
import { checkShown, notRunShown } from './haCheckJob';
import { Group, Pick, State } from './haParts';
import { Cover, ReadField, TipLabel } from './wizardParts';
import HaCheckResult from './HaCheckResult';
import SshProblem from './SshProblem';

/**
 * One node reached over ssh: what is typed for it (one row), what its connection check answered, and what the
 * node's check found. The check has two rounds (`onCheck`: the first sends no password and returns the host key;
 * `onAccept(on)`: the user confirms the key, and the second logs in with it and checks the node); while one goes
 * on the card is covered. The password stays in the caller's state and goes only into that second request.
 *
 * `labels`: { host, hostTip, sshPort, osUser, osPassword, ip, ipTip, ipInvalid, acceptFingerprint, version }; `L`:
 * the shared POC labels; `W`: the wizard's. `lead`: before the inputs in their row (a new node's role).
 * `hostLocked`: the host comes from the HA settings and cannot be changed here. `locked`: another check goes on
 * (one at a time). `hostName`, `hostVersion`: this host's, beside the node's.
 * `testId`: the card's; its parts take it as a prefix (`-host`, `-sshPort`, `-osUser`, `-osPassword`, `-ip`,
 * `-check`, `-result` with data-result, `-problem`, `-accept-key`, `-checks`).
 */
export default function SshTargetCard({ node, onChange, onCheck, onAccept, locked = false, hostLocked = false, lead = null, L, W, labels, hostName, hostVersion, testId }) {
  const part = (name) => `${testId}-${name}`;
  const setField = (key) => (e) => onChange({
    ssh: { ...node.ssh, [key]: e.target.value },
    // Another node or account: the earlier check and the accepted key no longer apply.
    check: null,
    accepted: false,
  });

  const { check } = node;
  const ip = (node.ssh.ip ?? '').trim();
  const ipBad = Boolean(ip) && !isIpv4(ip);
  const filled = node.ssh.host.trim() && node.ssh.osUser.trim() && !ipBad;
  const info = check?.report?.info ?? {};
  const result = check?.error ? 'error' : check?.result ?? '';
  const failed = sshCheckFailed(check);
  // Logged in, the key still to confirm, or no result (the check refused, or its state not read: why is said below).
  const stateLabel = failed ? L.sshStateFailed : check?.result === 'ok' ? L.sshStateConfirmed : check?.result ? L.sshStateTodo : L.sshStateUnknown;
  const input = (key, more) => (
    <Input
      label={labels[key]}
      value={node.ssh[key] ?? ''}
      onChange={setField(key)}
      data-testid={part(key)}
      {...more}
    />
  );
  return (
    <div className="relative flex flex-col gap-4" data-testid={testId}>
      <Cover show={node.checking} label={L.checking} testId={part('checking')} />
      <Group title={W.loginTitle}>
        <div className={`grid items-end gap-4 ${lead ? 'grid-cols-[180px_1.3fr_1fr_110px_1fr_1fr_auto]' : 'grid-cols-[1.3fr_1fr_110px_1fr_1fr_auto]'}`}>
          {lead}
          {input('host', { label: labels.hostTip ? <TipLabel label={labels.host} tip={labels.hostTip} testId={part('host-tip')} /> : labels.host, disabled: hostLocked })}
          {input('ip', { label: <TipLabel label={labels.ip} tip={labels.ipTip} testId={part('ip-tip')} />, autoComplete: 'off', error: ipBad ? labels.ipInvalid : undefined })}
          {input('sshPort', { type: 'number' })}
          {input('osUser', { autoComplete: 'off' })}
          {input('osPassword', { type: 'password', autoComplete: 'new-password' })}
          <Button onClick={onCheck} disabled={!filled || node.checking || locked} data-testid={part('check')}>{L.check}</Button>
        </div>
      </Group>
      <Group
        title={W.loginResultTitle}
        right={check && <span data-testid={part('result')} data-result={result}><State variant={failed ? 'rose' : check.result === 'ok' ? 'emerald' : 'slate'} label={stateLabel} /></span>}
      >
        {check?.error && <span className="break-words text-rose-600 dark:text-rose-400">{check.error}</span>}
        {failed && !check.error && (
          <SshProblem
            node={node.ssh.host.trim()}
            code={check.result}
            message={check.message}
            hint={check.error_action ?? check.action}
            causes={W.sshCauses}
            labels={W.sshLabels}
            testId={part('problem')}
          />
        )}
        {check?.report && (
          <div className="grid grid-cols-4 gap-x-8">
            <ReadField label={L.remoteHostname}><span className="font-mono">{info.hostname || '-'}</span></ReadField>
            <ReadField label={labels.version}>{info.version || '-'}</ReadField>
            <ReadField label={W.hostVersion}>{hostVersion || '-'}</ReadField>
            <ReadField label={L.remoteDatabases}><span className="font-mono">{info.cubrid_databases || '-'}</span></ReadField>
          </div>
        )}
        {check?.hostkey_sha256 && (
          <Pick
            label={(
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {labels.acceptFingerprint}
                {/* The whole fingerprint, on a line of its own when the row is short: it is what is confirmed. */}
                <small className="ml-auto flex items-center gap-3 text-13 font-medium text-slate-700 dark:text-slate-300">
                  <span className="shrink-0">{L.fingerprint}</span>
                  <code className="break-all font-mono font-normal text-slate-900 dark:text-slate-100">{check.hostkey_type} {check.hostkey_sha256}</code>
                </small>
              </span>
            )}
            checked={node.accepted}
            onChange={(e) => onAccept(e.target.checked)}
            disabled={node.checking || locked || !node.ssh.osPassword}
            data-testid={part('accept-key')}
          />
        )}
      </Group>
      {(check?.report || check?.notRun) && (
        <HaCheckResult
          {...checkShown(check, node.ssh.host.trim())}
          notRun={notRunShown(check?.notRun, W, hostName)}
          causes={W.sshCauses}
          labels={W.checkResult}
          testId={part('checks')}
        />
      )}
    </div>
  );
}
