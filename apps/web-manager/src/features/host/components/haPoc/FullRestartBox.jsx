import React from 'react';
import { DataTable, Group, KV, Notice } from './haParts';
import { rowsOf } from './haPocShared';

const list = (names, none = '-') => (Array.isArray(names) && names.length ? names.join(', ') : none);

/**
 * POC (HA node add): the plan's full restart (plan.full_restart), when existing nodes take new host names
 * in a running group: why, the stop and start order and what restarts on each node. The job does it once
 * the user agrees: the new nodes' first log copy needs the master to have read the new names, so it cannot
 * be left for later (CMS refuses that then: restart_needed_for_names).
 * `part`: 'agree' what is agreed (why, that it is part of the job, what an undo does; its tick is with the other agreements, PlanView),
 * 'details' how it goes (the orders, each node's restarts, the wait for the master).
 */
export default function FullRestartBox({ fullRestart, masterHost, W, L, part }) {
  if (!fullRestart?.needed) return null;
  const nodes = rowsOf(fullRestart.nodes);
  const reasons = rowsOf(fullRestart.reasons);
  if (part === 'details') {
    return (
      <Group title={W.fullRestartTitle} data-testid="ha-plan-full-restart" data-part="details">
        <KV
          labelWidth="110px"
          rows={[
            [W.fullRestartStopLabel, (
              <>
                <span className="block font-mono" data-testid="ha-full-restart-stop">{list(fullRestart.stop_order)}</span>
                <span className="block text-13">{W.fullRestartStopEach}</span>
              </>
            )],
            [W.fullRestartStartLabel, (
              <>
                <span className="block font-mono" data-testid="ha-full-restart-start">{list(fullRestart.start_order)}</span>
                <span className="block text-13">{W.fullRestartStartNote(masterHost || '-')}</span>
              </>
            )],
          ]}
        />
        {nodes.length > 0 && (
          <div data-testid="ha-full-restart-nodes">
            <DataTable
              columns={[
                { header: W.colNode, accessor: 'host', cellClassName: 'font-mono', render: (host) => <span data-testid={`ha-full-restart-node-${host}`}>{host}</span> },
                { header: W.colBroker, accessor: 'broker', render: (on) => (on ? W.restarts : '-') },
                { header: W.colGateway, accessor: 'gateway', render: (on) => (on ? W.restarts : '-') },
                { header: W.colOtherDbs, accessor: 'other_databases', cellClassName: 'font-mono', render: (names) => list(names) },
              ]}
              data={nodes.map((n) => ({ ...n, rowKey: n.host }))}
            />
          </div>
        )}
        <span className="text-13">{W.fullRestartManager}</span>
      </Group>
    );
  }
  return (
    <Notice title={W.fullRestartTitle} data-testid="ha-plan-full-restart" data-part="agree">
      <span>{W.fullRestartNote}</span>
      {reasons.length > 0 && (
        <div data-testid="ha-plan-full-restart-reasons">
          <DataTable
            columns={[
              { header: W.colNode, accessor: 'host', width: '140px', cellClassName: 'font-mono' },
              { header: W.fullRestartReasons, accessor: 'reasons', render: (codes) => (Array.isArray(codes) ? codes : []).map((code) => L.restartReason[code] ?? code).join(', ') },
            ]}
            data={reasons.map((r) => ({ ...r, rowKey: r.host }))}
          />
        </div>
      )}
      <span data-testid="ha-full-restart-in-job">{W.fullRestartInJob}</span>
      {fullRestart.rollback_restarts_group && <span>{W.fullRestartRollback}</span>}
    </Notice>
  );
}
