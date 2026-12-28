import React, { useState } from 'react';
import { hostApi } from '../../hostApi';
import { Input } from '../../../../components/ds/forms/Input';
import { Button } from '../../../../components/ds/foundation/Button';
import { errorText, isSshConfirmed, sshTarget } from './haPocShared';

/**
 * For many nodes at once (an HA group can have ten): one OS account put into
 * every node, and the first connection check (no password; it returns the
 * host key) run on every node in turn. Each key is still confirmed on its
 * own node's card. `nodes`/`setNodes`: the wizard's list of ssh nodes. `testId`: the box's; its parts take it as a
 * prefix (`-os-user`, `-os-password`, `-fill`, `-check`, `-count`).
 */
export default function BulkSshTools({ hostUid, nodes, setNodes, W, L, testId }) {
  const [osUser, setOsUser] = useState('');
  const [osPassword, setOsPassword] = useState('');
  const [checking, setChecking] = useState(false);

  // `ssh`: the inputs a check was sent with; its answer is dropped when they changed meanwhile.
  const patch = (id, change, ssh) => setNodes((prev) => prev.map((node) => {
    if (node.id !== id) return node;
    return ssh && node.ssh !== ssh ? { ...node, checking: false } : { ...node, ...change };
  }));

  const fillAll = () => setNodes((prev) => prev.map((node) => ({
    ...node,
    ssh: { ...node.ssh, osUser, osPassword },
    // Another account: the earlier check and the accepted key no longer apply.
    check: null,
    accepted: false,
  })));

  // One at a time: the node's CMS runs its requests in turn anyway.
  const checkAll = async () => {
    setChecking(true);
    for (const node of nodes) {
      if (!node.ssh.host.trim() || !node.ssh.osUser.trim() || isSshConfirmed(node)) continue;
      patch(node.id, { checking: true, accepted: false });
      try {
        const res = await hostApi.haAddNodesCheck(hostUid, sshTarget(node.ssh));
        patch(node.id, { checking: false, check: res ?? {} }, node.ssh);
      } catch (err) {
        patch(node.id, { checking: false, check: { error: errorText(err) } }, node.ssh);
      }
    }
    setChecking(false);
  };

  const confirmed = nodes.filter(isSshConfirmed).length;
  return (
    <div className="flex flex-col gap-2 p-3 rounded bg-slate-50 dark:bg-white/5" data-testid={testId}>
      <span className="text-13 text-slate-500">{W.bulkHint}</span>
      <div className="flex items-end gap-3 flex-wrap">
        <Input label={L.osUser} value={osUser} onChange={(e) => setOsUser(e.target.value)} autoComplete="off" data-testid={`${testId}-os-user`} />
        <Input label={L.osPassword} type="password" value={osPassword} onChange={(e) => setOsPassword(e.target.value)} autoComplete="new-password" data-testid={`${testId}-os-password`} />
        <Button variant="secondary" onClick={fillAll} disabled={!osUser.trim() || checking} data-testid={`${testId}-fill`}>{W.bulkFill}</Button>
        <Button variant="secondary" onClick={checkAll} disabled={checking || nodes.length === 0} data-testid={`${testId}-check`}>{checking ? L.checking : W.bulkCheck}</Button>
      </div>
      <span className="text-13" data-testid={`${testId}-count`}>{W.confirmedCount(confirmed, nodes.length)}</span>
    </div>
  );
}
