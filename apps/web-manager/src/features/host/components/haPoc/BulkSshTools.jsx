import React, { useState } from 'react';
import { Input } from '../../../../components/ds/forms/Input';
import { Button } from '../../../../components/ds/foundation/Button';
import { isSshConfirmed } from './haPocShared';
import { Group } from './haParts';

/**
 * For many nodes at once (an HA group can have ten): one OS account put into
 * every node, and the first connection check (no password; it returns the
 * host key) run on every node in turn. Each key is still confirmed on its
 * own node's card. `nodes`/`setNodes`: the wizard's list of ssh nodes; `onCheck(node)`: a node's first check;
 * `locked`: another check goes on. `testId`: the box's; its parts take it as a prefix (`-os-user`, `-os-password`,
 * `-fill`, `-check`, `-count`).
 */
export default function BulkSshTools({ nodes, setNodes, onCheck, locked = false, W, L, testId }) {
  const [osUser, setOsUser] = useState('');
  const [osPassword, setOsPassword] = useState('');
  const [checking, setChecking] = useState(false);

  const fillAll = () => setNodes((prev) => prev.map((node) => ({
    ...node,
    ssh: { ...node.ssh, osUser, osPassword },
    // Another account: the earlier check and the accepted key no longer apply.
    check: null,
    accepted: false,
  })));

  // One at a time: the host runs one check at a time.
  const checkAll = async () => {
    setChecking(true);
    for (const node of nodes) {
      if (!node.ssh.host.trim() || !node.ssh.osUser.trim() || isSshConfirmed(node)) continue;
      await onCheck(node);
    }
    setChecking(false);
  };

  const confirmed = nodes.filter(isSshConfirmed).length;
  return (
    <Group title={L.sshPagerBulk} data-testid={testId}>
      <span>{W.bulkHint}</span>
      <div className="grid grid-cols-[1fr_1fr_auto_auto] items-end gap-4">
        <Input label={L.osUser} value={osUser} onChange={(e) => setOsUser(e.target.value)} autoComplete="off" data-testid={`${testId}-os-user`} />
        <Input label={L.osPassword} type="password" value={osPassword} onChange={(e) => setOsPassword(e.target.value)} autoComplete="new-password" data-testid={`${testId}-os-password`} />
        <Button variant="secondary" onClick={fillAll} disabled={!osUser.trim() || checking || locked} data-testid={`${testId}-fill`}>{W.bulkFill}</Button>
        <Button onClick={checkAll} disabled={checking || locked || nodes.length === 0} data-testid={`${testId}-check`}>{checking ? L.checking : W.bulkCheck}</Button>
      </div>
      <span className="text-slate-900 dark:text-slate-100" data-testid={`${testId}-count`}>{W.confirmedCount(confirmed, nodes.length)}</span>
    </Group>
  );
}
