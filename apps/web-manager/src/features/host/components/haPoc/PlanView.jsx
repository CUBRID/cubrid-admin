import React, { useState } from 'react';
import StageSteps from './StageSteps';
import HostsTable from './HostsTable';
import DiffTable from './DiffTable';
import FullRestartBox from './FullRestartBox';
import { DataTable, Group, KV, Notice, Pairs, Pick, State } from './haParts';
import { HaCheckTable } from './HaCheckResult';
import { isPromoteStep, oldRecordRows, oldRecordsInUse, rowsOf, warningsBesideTables } from './haPocShared';
import OldRecords from './OldRecords';
import HaSubViewTabs from './HaSubViewTabs';
import { planSwitching } from './planSections';

// POC (HA node add): what CMS's plan (ha_task, action plan) says it
// will do, shown before run: the nodes and their roles, the promotion to HA
// master (single server), the backup source when it is not the master, the other databases on the new nodes, each new
// node's paths, what changes in which file, the sizes, the replication
// processes added, the warnings, and the steps run will follow.
// Nothing has changed yet when it is shown.

const mono = 'font-mono';
const path = 'font-mono break-all';

const megabytes = (bytes) => {
  if (bytes === null || bytes === undefined || bytes === '') return '-';
  const n = Number(bytes);
  return Number.isFinite(n) ? `${(n / 1024 / 1024).toFixed(1)} MB` : '-';
};

/** A transfer time in seconds as the screen says it ("-" when there is none: no limit, or not known). */
const duration = (secs, W) => {
  if (secs === null || secs === undefined || secs === '') return '-';
  const n = Number(secs);
  if (!Number.isFinite(n)) return '-';
  if (n < 60) return W.seconds(n);
  const min = Math.ceil(n / 60);
  return min < 60 ? W.minutes(min) : W.hoursMinutes(Math.floor(min / 60), min % 60);
};

const OWN_BOX = new Set(['confirm_full_restart', 'confirm_old_records_removal']);
const PK_VARIANT = { ok: 'emerald', partial: 'amber', failed: 'rose' };

/**
 * `plan`: the status response's plan. `agreed`: the confirmation keys the
 * user gave (here or in the first step); `onAgree(key, on)`.
 * `dbaPasswords`, `onDbaPassword(db, value)`: the dba passwords typed for removing an earlier node's records (OldRecords).
 * `section`: the part shown, all of it by default (planSections): 'overview' (the nodes, the promotion), 'names' (how
 * each node finds host names, when they switch), 'hosts' (the host name table), 'changes'
 * (the service and what changes in which file, one node at a time), 'env' (the environment and HA parameters that
 * differ from this host, one node at a time), 'paths', 'steps', 'checks' (warnings, archives),
 * 'transfer' (sizes and transfer, the replication processes added), 'restart' (how the full
 * restart goes), 'agree' (what is agreed or typed before the run: the restarts, an earlier node's
 * records, their ticks together; `beside`: put next to those (the automatic undo)),
 * 'pk' (the tables without a primary key).
 */
export default function PlanView({ plan, W, L, agreed, onAgree, dbaPasswords = {}, onDbaPassword, beside = null, section = 'all' }) {
  const show = (name) => section === 'all' || section === name;
  const list = (names) => (Array.isArray(names) && names.length ? names.join(', ') : W.none);
  const roleName = { master: W.roleMaster, slave: W.roleSlave, replica: W.roleReplica };
  // The full restart and the removal of an earlier node's records are agreed in their own boxes.
  const asked = Array.isArray(plan.confirm_required) ? plan.confirm_required : [];
  const required = asked.filter((key) => !OWN_BOX.has(key));
  const confirmLabel = {
    confirm_master_restart: W.singleConfirm,
    confirm_other_db_restart: W.otherConfirm,
    confirm_new_node_db_restart: W.newNodeDbConfirm,
  };
  const steps = plan.steps ?? [];
  const newNodeDbs = rowsOf(plan.new_node_databases).filter((n) => (n.running?.length ?? 0) + (n.staying_single?.length ?? 0) > 0);
  // What is agreed, together: the full restart and the removal of an earlier node's records, then CMS's other confirmations.
  const oldRecords = oldRecordRows(plan.old_records);
  const agreements = [
    plan.full_restart?.needed && plan.full_restart.chosen && ['confirm_full_restart', W.fullRestartConfirm, 'ha-full-restart-confirm'],
    oldRecords.length > 0 && !oldRecordsInUse(oldRecords) && ['confirm_old_records_removal', L.oldRecordsConfirm, 'ha-plan-old-records-confirm'],
    ...required.map((key) => [key, confirmLabel[key] ?? key, `ha-plan-confirm-${key}`]),
  ].filter(Boolean);
  // A row per path; a node and its database are named on the first of theirs.
  const paths = rowsOf(plan.node_paths).flatMap((p) => [
    ['vol', W.colVol], ['log', W.colLog], ['lob', W.colLob], ['repl_log_home', W.colReplLog], ['receive', W.colReceive],
  ].map(([key, kind], i) => ({ rowKey: `${p.host}|${p.db}|${key}`, host: i === 0 ? p.host : '', db: i === 0 ? p.db : '', kind, path: p[key] || '-' })));
  const pkChecks = rowsOf(plan.primary_key_check);
  const pkStatus = { ok: W.pkOk, partial: W.pkPartial, failed: W.pkFailed, not_logged_in: W.pkNotLoggedIn };
  const pkFound = (c) => [
    Array.isArray(c.tables) && c.tables.length > 0 ? W.pkTables(c.tables.join(', ')) : (c.status === 'ok' ? W.pkNone : ''),
    c.message,
  ].filter(Boolean).join(' ');
  const nameLabel = (key) => W.nameResOption[key] ?? key;
  const dbSizes = rowsOf(plan.databases);
  const processes = rowsOf(plan.process_increase);
  const limit = plan.transfer_limit_mb_per_sec;
  const archives = rowsOf(plan.archive_check?.databases);
  const warnings = warningsBesideTables(plan);
  // Existing nodes that find names with the OS while the job writes cubrid_hosts.conf (they switch, and the group restarts).
  const existingHosts = new Set(rowsOf(plan.nodes).filter((n) => !n.new).map((n) => n.host));
  const existingNames = rowsOf(plan.name_nodes).filter((n) => existingHosts.has(n.host));
  const switching = planSwitching(plan);
  const serviceRows = rowsOf(plan.service_heartbeat?.nodes);
  // The changes and the differences shown one node at a time on their own parts (all of them in the whole plan).
  const nodesOf = (lists) => {
    const hosts = new Set(lists.flatMap((rows) => rowsOf(rows).map((r) => r.host)));
    const known = rowsOf(plan.nodes).map((n) => n.host);
    return [...known.filter((h) => hosts.has(h)), ...[...hosts].filter((h) => !known.includes(h))];
  };
  const pickNodes = section === 'changes' ? nodesOf([plan.service_heartbeat?.nodes, plan.changes])
    : section === 'env' ? nodesOf([plan.env_diffs, plan.ha_param_diffs]) : [];
  const [changeNode, setChangeNode] = useState(null);
  const changeShown = pickNodes.length > 1 ? (pickNodes.includes(changeNode) ? changeNode : pickNodes[0]) : null;
  const ofShown = (rows) => rowsOf(rows).filter((r) => !changeShown || r.host === changeShown);
  const nodePicker = changeShown && (
    <HaSubViewTabs view={changeShown} onView={setChangeNode} views={pickNodes} labels={Object.fromEntries(pickNodes.map((h) => [h, h]))} testId="ha-plan-change-node" />
  );
  // A table's first column, with the row's test id on it.
  const named = (header, accessor, testId) => ({ header, accessor, cellClassName: mono, render: (v) => <span data-testid={`${testId}-${v}`}>{v}</span> });
  return (
    <div className="flex flex-col gap-4" data-testid="ha-plan" data-section={section}>
      {show('overview') && (
        <div className="grid grid-cols-2 gap-4">
          <Group title={W.planTabs.overview}>
            <Pairs
              rows={[
                [W.colNode, `${plan.local?.host ?? '-'} (${plan.local?.state ?? '-'})`],
                [W.roleMaster, plan.master_host ?? '-'],
                [W.colDatabase, list(plan.db_names)],
                plan.name_resolution_used && [W.nameResTitle, (
                  <span data-testid="ha-plan-name-res">
                    {nameLabel(plan.name_resolution_used)}
                  </span>
                )],
              ]}
            />
            {plan.backup_source?.host && plan.backup_source.state !== 'master' && (
              <span data-testid="ha-plan-backup-source">
                {W.planBackupSource(plan.backup_source.host, roleName[plan.backup_source.state] ?? plan.backup_source.state, plan.master_host ?? '-')}
              </span>
            )}
          </Group>
          <Group title={W.haNodes}>
            <DataTable
              columns={[
                { header: W.colNode, accessor: 'host', cellClassName: mono, render: (host, n) => <span data-testid={`ha-plan-node-${host}`}>{host}{n.local ? ` (${W.thisHost})` : ''}</span> },
                { header: W.role, accessor: 'role', render: (role, n) => `${roleName[role] ?? role}${n.new ? ` · ${W.planNew}` : ''}` },
                { header: W.colVersion, accessor: 'version', render: (v) => v ?? '-' },
              ]}
              data={rowsOf(plan.nodes).map((n) => ({ ...n, rowKey: n.host }))}
            />
          </Group>
        </div>
      )}
      {show('names') && switching && (
        <Group title={W.nameNodesTitle} data-testid="ha-plan-name-switch">
          <span>{W.nameResSwitchNote}</span>
          <DataTable
            columns={[named(W.colNode, 'host', 'ha-plan-name-node'), { header: W.nameResTitle, accessor: 'use_user_hosts', render: (on) => W.nameNodesNow[on ? 'yes' : 'no'] }]}
            data={existingNames.map((n) => ({ ...n, rowKey: n.host }))}
          />
        </Group>
      )}

      {show('hosts') && <HostsTable rows={plan.hosts_table} W={W} />}

      {show('restart') && <FullRestartBox fullRestart={plan.full_restart} masterHost={plan.master_host} W={W} L={L} part="details" />}
      {/* What a confirmation asked on the agreements is about (the databases that restart): beside it there too. */}
      {(show('overview') || (section === 'agree' && required.some((k) => k === 'confirm_master_restart' || k === 'confirm_other_db_restart'))) && plan.convert && (
        <Notice title={W.promoteTitle} data-testid="ha-plan-convert">
          <span>{W.singleWarning}</span>
          <KV
            labelWidth="280px"
            rows={[
              [W.haList, list(plan.convert.ha_databases)],
              [W.restartList, list(plan.convert.restart_databases)],
              [W.otherRestartList, list(plan.convert.other_running_databases)],
              [W.singleStayList, list(plan.convert.single_databases)],
            ]}
          />
        </Notice>
      )}
      {(show('overview') || (section === 'agree' && required.includes('confirm_new_node_db_restart'))) && newNodeDbs.length > 0 && (
        <Notice title={W.newNodeDbsTitle} data-testid="ha-plan-new-node-dbs">
          <span>{W.newNodeDbsNote}</span>
          <DataTable
            columns={[
              { ...named(W.colNode, 'host', 'ha-plan-new-node-dbs'), width: '140px' },
              { header: W.newNodeDbsRunning, accessor: 'running', cellClassName: mono, render: list },
              { header: W.newNodeDbsSingle, accessor: 'staying_single', cellClassName: mono, render: list },
            ]}
            data={newNodeDbs.map((n) => ({ ...n, rowKey: n.host }))}
          />
        </Notice>
      )}
      {show('agree') && (
      <>
      <FullRestartBox
        fullRestart={plan.full_restart}
        W={W}
        L={L}
        part="agree"
      />
      <OldRecords
        rows={plan.old_records}
        L={L}
        needed={plan.dba_password_needed}
        passwords={dbaPasswords}
        onPassword={onDbaPassword}
        testId="ha-plan-old-records"
      />
      {(agreements.length > 0 || beside) && (
        <div className="flex gap-4 [&>*]:min-w-0 [&>*]:flex-1">
          {agreements.length > 0 && (
            <div className="flex flex-col flex-[1.6]! [&>*]:grow">
              <Group title={L.agreeTitle} data-testid="ha-plan-confirm">
                {agreements.map(([key, label, testId]) => (
                  <Pick key={key} label={label} checked={agreed.includes(key)} onChange={(e) => onAgree(key, e.target.checked)} data-testid={testId} />
                ))}
              </Group>
            </div>
          )}
          {beside}
        </div>
      )}
      </>
      )}

      {show('pk') && pkChecks.length > 0 && (
        <Group title={W.pkTitle} data-testid="ha-plan-pk">
          <DataTable
            columns={[named(W.colDatabase, 'db', 'ha-plan-pk'), {
              header: W.colCheck,
              accessor: 'status',
              render: (status, c) => (
                <>
                  <State variant={PK_VARIANT[status]} label={pkStatus[status] ?? status} />
                  {pkFound(c) && <span className="mt-1 block text-13 break-words">{pkFound(c)}</span>}
                </>
              ),
            }]}
            data={pkChecks.map((c) => ({ ...c, rowKey: c.db }))}
          />
          <span className="text-13">{W.pkNote}</span>
        </Group>
      )}
      {show('checks') && warnings.length > 0 && (
        <Notice title={W.planTabs.checks}>
          <div data-testid="ha-plan-warnings">
            <HaCheckTable warnings={warnings} causes={W.sshCauses} labels={W.checkResult} testId="ha-plan-check" />
          </div>
        </Notice>
      )}

      {(section === 'changes' || section === 'env') && nodePicker}
      {show('env') && (
      <>
      <DiffTable rows={ofShown(plan.env_diffs)} title={W.envDiffsTitle} keyLabel={W.colVariable} W={W} testId="ha-plan-env-diffs" />
      <DiffTable rows={ofShown(plan.ha_param_diffs)} title={W.haParamDiffsTitle} keyLabel={W.colParameter} W={W} testId="ha-plan-ha-param-diffs" />
      </>
      )}
      {show('changes') && ofShown(serviceRows).length > 0 && (
        <Group title={W.serviceHbPlanTitle} data-testid="ha-plan-service">
          <DataTable
            columns={[
              named(W.colNode, 'host', 'ha-plan-service'),
              { header: W.colServiceNow, accessor: 'service', cellClassName: path, render: (v) => v || W.notSet },
              { header: W.colServiceAfter, accessor: 'after', cellClassName: path, render: (v, n) => (v === n.service ? W.serviceSame : (v || W.notSet)) },
            ]}
            data={ofShown(serviceRows).map((n) => ({ ...n, rowKey: n.host }))}
          />
          <span className="text-13">{W.serviceHbScope}</span>
        </Group>
      )}
      {show('checks') && archives.length > 0 && (
        <Group title={W.archiveTitle(plan.archive_check.master ?? '-')} data-testid="ha-plan-archives">
          <DataTable
            columns={[
              named(W.colDatabase, 'db', 'ha-plan-archive'),
              { header: 'force_remove_log_archives', accessor: 'force_remove_log_archives', cellClassName: mono, render: (v) => v ?? '-' },
              { header: 'log_max_archives', accessor: 'log_max_archives', cellClassName: mono, render: (v) => v ?? '-' },
              {
                header: W.colCheck,
                accessor: 'status',
                render: (status, a) => (
                  <>
                    <State variant={status === 'warn' ? 'amber' : 'emerald'} label={W.archiveStatus[status] ?? status} />
                    {a.message && <span className="mt-1 block text-13 break-words">{a.message}</span>}
                  </>
                ),
              },
            ]}
            data={archives.map((a) => ({ ...a, rowKey: a.db }))}
          />
        </Group>
      )}

      {show('transfer') && (
        <Group title={W.transferTitle} data-testid="ha-plan-transfer">
          <span>{W.planSizes(megabytes(plan.backup_bytes), megabytes(plan.transfer_bytes))}</span>
          {dbSizes.length > 0 && (
            <>
              <span>{Number(limit) > 0 ? W.transferAt(limit) : W.transferNoLimit}</span>
              <DataTable
                columns={[
                  named(W.colDatabase, 'db', 'ha-plan-transfer'),
                  { header: W.colMaxSize, accessor: 'backup_bytes_max', render: megabytes },
                  { header: W.colMaxTime, accessor: 'transfer_seconds_max', render: (v) => duration(v, W) },
                  { header: W.colEstSize, accessor: 'backup_bytes_est', render: megabytes },
                  { header: W.colEstTime, accessor: 'transfer_seconds_est', render: (v) => duration(v, W) },
                ]}
                data={dbSizes.map((d) => ({ ...d, rowKey: d.db }))}
              />
              {plan.transfer_seconds_max !== null && plan.transfer_seconds_max !== undefined && (
                <span>{W.transferTotal(duration(plan.transfer_seconds_max, W))}</span>
              )}
              <span className="text-13">{W.transferNote}</span>
            </>
          )}
        </Group>
      )}
      {show('transfer') && processes.length > 0 && (
        <Group title={W.planProcesses}>
          <DataTable
            columns={[
              named(W.colNode, 'host', 'ha-plan-process'),
              { header: 'copylogdb', accessor: 'copylogdb', render: (n) => `+${n ?? 0}` },
              { header: 'applylogdb', accessor: 'applylogdb', render: (n) => `+${n ?? 0}` },
            ]}
            data={processes.map((p) => ({ ...p, rowKey: p.host }))}
          />
        </Group>
      )}

      {show('paths') && paths.length > 0 && (
        <Group title={W.planPaths} data-testid="ha-plan-paths">
          <DataTable
            columns={[
              { header: W.colNode, accessor: 'host', cellClassName: mono },
              { header: W.colDatabase, accessor: 'db', cellClassName: mono },
              { header: W.colItem, accessor: 'kind' },
              { header: W.planTabs.paths, accessor: 'path', cellClassName: path },
            ]}
            data={paths}
          />
        </Group>
      )}

      {show('changes') && (
        <Group title={W.planChanges} data-testid="ha-plan-changes">
          <DataTable
            columns={[
              ...(changeShown ? [] : [{ header: W.colNode, accessor: 'host', cellClassName: mono }]),
              { header: W.colFile, accessor: 'file', cellClassName: mono },
              { header: W.colKey, accessor: 'key', cellClassName: mono },
              { header: W.colBefore, accessor: 'before', cellClassName: path, render: (v) => v || '-' },
              { header: W.colAfter, accessor: 'after', cellClassName: path, render: (v) => v || '-' },
            ]}
            data={ofShown(plan.changes).map((c) => ({ ...c, rowKey: `${c.host}|${c.file}|${c.key}` }))}
          />
        </Group>
      )}

      {show('steps') && (
        <Group title={W.planSteps(steps.filter((step) => plan.convert || !isPromoteStep(step)).length)}>
          <div className="overflow-clip rounded-xl border border-slate-200 dark:border-white/10">
            <StageSteps steps={steps} groups={L.stageGroups} titles={L.stepTitles} promoting={Boolean(plan.convert)} testId="ha-plan-steps" />
          </div>
        </Group>
      )}
    </div>
  );
}
