import React, { useState } from 'react';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Typography } from '../../../../components/ds/foundation/Typography';
import StageSteps from './StageSteps';
import HostsTable from './HostsTable';
import DiffTable from './DiffTable';
import FullRestartBox from './FullRestartBox';
import { isPromoteStep, rowsOf, warningsBesideTables } from './haPocShared';
import StaleLocks from './StaleLocks';
import OldRecords from './OldRecords';
import HaSubViewTabs from './HaSubViewTabs';
import { planSwitching } from './planSections';

// POC (HA node add): what CMS's plan (ha_task, action plan) says it
// will do, shown before run: the nodes and their roles, the promotion to HA
// master (single server), the backup source when it is not the master, the other databases on the new nodes, each new
// node's paths, what changes in which file, the sizes, the replication
// processes added, the warnings, and the steps run will follow.
// Nothing has changed yet when it is shown.

const cell = 'py-1 pr-6 align-top';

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

const OWN_BOX = new Set(['confirm_full_restart', 'clear_stale_locks', 'take_over_lost_owner', 'confirm_old_records_removal']);

/**
 * `plan`: the status response's plan. `agreed`: the confirmation keys the
 * user gave (here or in the first step); `onAgree(key, on)`. `hostsEdits`,
 * `onEditHost`, `hostsStale`: the host name table's IPs the user typed (HostsTable).
 * `dbaPasswords`, `onDbaPassword(db, value)`: the dba passwords typed for removing an earlier node's records (OldRecords).
 * `section`: the part shown, all of it by default (planSections): 'overview' (the nodes, the promotion), 'names' (how
 * each node finds host names, when they switch), 'hosts' (the host name table, its IPs corrected there), 'changes'
 * (the service and what changes in which file, one node at a time), 'env' (the environment and HA parameters that
 * differ from this host, one node at a time), 'paths', 'steps' (in a box of their own), 'checks' (warnings, archives),
 * 'transfer' (sizes and transfer, the replication processes added), 'restart' (how the full
 * restart goes), 'agree' (what is agreed or typed before the run: the restarts, the locks, an earlier node's records,
 * the tables without a primary key).
 */
export default function PlanView({
  plan, W, L, agreed, onAgree, hostsEdits, onEditHost, hostsStale = false,
  dbaPasswords = {}, onDbaPassword, section = 'all',
}) {
  const show = (name) => section === 'all' || section === name;
  // What a confirmation asked on the agreements is about (the databases that restart): beside it there too.
  const list = (names) => (Array.isArray(names) && names.length ? names.join(', ') : W.none);
  const roleName = { master: W.roleMaster, slave: W.roleSlave, replica: W.roleReplica };
  // The full restart and the stale locks (of ended jobs, of a lost host's job) are agreed in their own boxes.
  const asked = Array.isArray(plan.confirm_required) ? plan.confirm_required : [];
  const required = asked.filter((key) => !OWN_BOX.has(key));
  const confirmLabel = {
    confirm_master_restart: W.singleConfirm,
    confirm_other_db_restart: W.otherConfirm,
    confirm_new_node_db_restart: W.newNodeDbConfirm,
  };
  const steps = plan.steps ?? [];
  const newNodeDbs = rowsOf(plan.new_node_databases).filter((n) => (n.running?.length ?? 0) + (n.staying_single?.length ?? 0) > 0);
  const paths = rowsOf(plan.node_paths);
  const pkChecks = rowsOf(plan.primary_key_check);
  const pkStatus = { ok: W.pkOk, partial: W.pkPartial, failed: W.pkFailed, not_logged_in: W.pkNotLoggedIn };
  const pkStyle = { ok: 'text-emerald-600', partial: 'text-amber-600', failed: 'text-rose-500', not_logged_in: 'text-slate-500' };
  const nameLabel = (key) => W.nameResOption[key] ?? key;
  const dbSizes = rowsOf(plan.databases);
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
  return (
    <div className="flex flex-col gap-4 text-13" data-testid="ha-plan" data-section={section}>
      {show('overview') && (
      <>
      <span>{W.planLocal(plan.local?.host ?? '-', plan.local?.state ?? '-')} · {W.planMaster(plan.master_host ?? '-')}</span>
      {plan.backup_source?.host && plan.backup_source.state !== 'master' && (
        <span data-testid="ha-plan-backup-source">
          {W.planBackupSource(plan.backup_source.host, roleName[plan.backup_source.state] ?? plan.backup_source.state, plan.master_host ?? '-')}
        </span>
      )}
      <span>{W.colDatabase}: {list(plan.db_names)}</span>
      {plan.name_resolution_used && (
        <span data-testid="ha-plan-name-res">
          {W.planNameRes(nameLabel(plan.name_resolution_used))}
          {plan.name_resolution && plan.name_resolution !== plan.name_resolution_used && (
            <span className="block text-amber-700 dark:text-amber-300">{W.planNameResChanged(nameLabel(plan.name_resolution), nameLabel(plan.name_resolution_used))}</span>
          )}
        </span>
      )}

      <Typography variant="h4">{W.haNodes}</Typography>
      <table className="w-fit border-collapse">
        <thead>
          <tr className="text-left text-slate-500">
            <th className={`${cell} font-medium`}>{W.colNode}</th>
            <th className={`${cell} font-medium`}>{W.role}</th>
            <th className={`${cell} font-medium`}>{W.colVersion}</th>
          </tr>
        </thead>
        <tbody>
          {rowsOf(plan.nodes).map((node) => (
            <tr key={node.host} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-plan-node-${node.host}`}>
              <td className={`${cell} font-mono`}>{node.host}{node.local ? ` (${W.thisHost})` : ''}</td>
              <td className={cell}>{roleName[node.role] ?? node.role}{node.new ? ` · ${W.planNew}` : ''}</td>
              <td className={cell}>{node.version ?? '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>

      </>
      )}
      {show('names') && switching && (
        <div className="flex flex-col gap-1" data-testid="ha-plan-name-switch">
          <Typography variant="h4">{W.nameNodesTitle}</Typography>
          <span className="text-amber-700 dark:text-amber-300">{W.nameResSwitchNote}</span>
          <table className="w-fit border-collapse">
            <tbody>
              {existingNames.map((n) => (
                <tr key={n.host} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-plan-name-node-${n.host}`}>
                  <td className={`${cell} font-mono`}>{n.host}</td>
                  <td className={cell}>{W.nameNodesNow[n.use_user_hosts ? 'yes' : 'no']}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {show('hosts') && (
      <HostsTable
        rows={plan.hosts_table}
        W={W}
        edits={hostsEdits}
        onEdit={onEditHost}
        editable={plan.name_resolution_used === 'cubrid_hosts' && Boolean(onEditHost)}
        stale={hostsStale}
      />
      )}

      {section === 'restart' && <FullRestartBox fullRestart={plan.full_restart} masterHost={plan.master_host} W={W} L={L} part="details" />}
      {(show('overview') || (section === 'agree' && required.some((k) => k === 'confirm_master_restart' || k === 'confirm_other_db_restart'))) && plan.convert && (
        <div className="flex flex-col gap-1 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10" data-testid="ha-plan-convert">
          <Typography variant="h4">{W.promoteTitle}</Typography>
          <span className="text-amber-700 dark:text-amber-300">{W.singleWarning}</span>
          <span>{W.haList} <b>{list(plan.convert.ha_databases)}</b></span>
          <span>{W.restartList} <b>{list(plan.convert.restart_databases)}</b></span>
          <span>{W.otherRestartList} {list(plan.convert.other_running_databases)}</span>
          <span>{W.singleStayList} {list(plan.convert.single_databases)}</span>
        </div>
      )}
      {(show('overview') || (section === 'agree' && required.includes('confirm_new_node_db_restart'))) && newNodeDbs.length > 0 && (
        <div className="flex flex-col gap-1 p-3 rounded border border-amber-300 bg-amber-50 dark:bg-amber-500/10" data-testid="ha-plan-new-node-dbs">
          <Typography variant="h4">{W.newNodeDbsTitle}</Typography>
          <span className="text-amber-700 dark:text-amber-300">{W.newNodeDbsNote}</span>
          {newNodeDbs.map((n) => (
            <span key={n.host} data-testid={`ha-plan-new-node-dbs-${n.host}`}>
              <b className="font-mono">{n.host}</b>: {W.newNodeDbsRunning} {list(n.running)} · {W.newNodeDbsSingle} {list(n.staying_single)}
            </span>
          ))}
        </div>
      )}
      {show('agree') && (
      <>
      <FullRestartBox
        fullRestart={plan.full_restart}
        masterHost={plan.master_host}
        W={W}
        L={L}
        agreed={agreed.includes('confirm_full_restart')}
        onAgree={(on) => onAgree('confirm_full_restart', on)}
        part={section === 'agree' ? 'agree' : 'all'}
      />
      <StaleLocks locks={plan.stale_locks} required={asked} W={W} agreed={agreed} onAgree={onAgree} />
      <OldRecords
        rows={plan.old_records}
        L={L}
        needed={plan.dba_password_needed}
        passwords={dbaPasswords}
        onPassword={onDbaPassword}
        agreed={agreed.includes('confirm_old_records_removal')}
        onAgree={(on) => onAgree('confirm_old_records_removal', on)}
        testId="ha-plan-old-records"
      />
      {required.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="ha-plan-confirm">
          {required.map((key) => (
            <Checkbox key={key} label={confirmLabel[key] ?? key} checked={agreed.includes(key)} onChange={(e) => onAgree(key, e.target.checked)} data-testid={`ha-plan-confirm-${key}`} />
          ))}
        </div>
      )}
      </>
      )}

      {show('agree') && pkChecks.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="ha-plan-pk">
          <Typography variant="h4">{W.pkTitle}</Typography>
          <span className="text-slate-500">{W.pkNote}</span>
          <table className="w-fit border-collapse">
            <tbody>
              {pkChecks.map((c) => (
                <tr key={c.db} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-plan-pk-${c.db}`}>
                  <td className={`${cell} font-mono`}>{c.db}</td>
                  <td className={`${cell} ${pkStyle[c.status] ?? ''}`}>{pkStatus[c.status] ?? c.status}</td>
                  <td className={`${cell} font-mono break-all`}>
                    {Array.isArray(c.tables) && c.tables.length > 0 ? W.pkTables(c.tables.join(', ')) : (c.status === 'ok' ? W.pkNone : '')}
                    {c.message ? ` ${c.message}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {show('checks') && warnings.length > 0 && (
        <div className="flex flex-col gap-1 text-amber-700 dark:text-amber-300" data-testid="ha-plan-warnings">
          {warnings.map((text) => <span key={text}>{text}</span>)}
        </div>
      )}

      {(section === 'changes' || section === 'env') && nodePicker}
      {show('env') && (
      <>
      <DiffTable rows={ofShown(plan.env_diffs)} title={W.envDiffsTitle} keyLabel={W.colVariable} W={W} testId="ha-plan-env-diffs" />
      <DiffTable rows={ofShown(plan.ha_param_diffs)} title={W.haParamDiffsTitle} keyLabel={W.colParameter} W={W} testId="ha-plan-ha-param-diffs" />
      </>
      )}
      {show('changes') && ofShown(serviceRows).length > 0 && (
        <div className="flex flex-col gap-1" data-testid="ha-plan-service">
          <Typography variant="h4">{W.serviceHbPlanTitle}</Typography>
          <span className="text-slate-500">{W.serviceHbScope}</span>
          <table className="w-fit border-collapse">
            <thead>
              <tr className="text-left text-slate-500">
                <th className={`${cell} font-medium`}>{W.colNode}</th>
                <th className={`${cell} font-medium`}>{W.colServiceNow}</th>
                <th className={`${cell} font-medium`}>{W.colServiceAfter}</th>
              </tr>
            </thead>
            <tbody>
              {ofShown(serviceRows).map((n) => (
                <tr key={n.host} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-plan-service-${n.host}`}>
                  <td className={`${cell} font-mono`}>{n.host}</td>
                  <td className={`${cell} font-mono`}>{n.service || W.notSet}</td>
                  <td className={`${cell} font-mono`}>{n.after === n.service ? W.serviceSame : (n.after || W.notSet)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {show('checks') && archives.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="ha-plan-archives">
          <Typography variant="h4">{W.archiveTitle(plan.archive_check.master ?? '-')}</Typography>
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-left text-slate-500">
                <th className={`${cell} font-medium`}>{W.colDatabase}</th>
                <th className={`${cell} font-medium`}>force_remove_log_archives</th>
                <th className={`${cell} font-medium`}>log_max_archives</th>
                <th className={`${cell} font-medium`}>{W.colCheck}</th>
              </tr>
            </thead>
            <tbody>
              {archives.map((a) => (
                <tr key={a.db} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-plan-archive-${a.db}`}>
                  <td className={`${cell} font-mono`}>{a.db}</td>
                  <td className={`${cell} font-mono`}>{a.force_remove_log_archives ?? '-'}</td>
                  <td className={`${cell} font-mono`}>{a.log_max_archives ?? '-'}</td>
                  <td className={`${cell} ${a.status === 'warn' ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-600'}`}>
                    {W.archiveStatus[a.status] ?? a.status}
                    {a.message ? <span className="block text-slate-500 break-all">{a.message}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {show('transfer') && <span>{W.planSizes(megabytes(plan.backup_bytes), megabytes(plan.transfer_bytes))}</span>}
      {show('transfer') && dbSizes.length > 0 && (
        <div className="flex flex-col gap-1" data-testid="ha-plan-transfer">
          <Typography variant="h4">{W.transferTitle}</Typography>
          <span>{Number(limit) > 0 ? W.transferAt(limit) : W.transferNoLimit}</span>
          <span className="text-slate-500">{W.transferNote}</span>
          <table className="w-fit border-collapse">
            <thead>
              <tr className="text-left text-slate-500">
                <th className={`${cell} font-medium`}>{W.colDatabase}</th>
                <th className={`${cell} font-medium`}>{W.colMaxSize}</th>
                <th className={`${cell} font-medium`}>{W.colMaxTime}</th>
                <th className={`${cell} font-medium`}>{W.colEstSize}</th>
                <th className={`${cell} font-medium`}>{W.colEstTime}</th>
              </tr>
            </thead>
            <tbody>
              {dbSizes.map((d) => (
                <tr key={d.db} className="border-t border-slate-100 dark:border-white/5" data-testid={`ha-plan-transfer-${d.db}`}>
                  <td className={`${cell} font-mono`}>{d.db}</td>
                  <td className={cell}>{megabytes(d.backup_bytes_max)}</td>
                  <td className={cell}>{duration(d.transfer_seconds_max, W)}</td>
                  <td className={cell}>{megabytes(d.backup_bytes_est)}</td>
                  <td className={cell}>{duration(d.transfer_seconds_est, W)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {plan.transfer_seconds_max !== null && plan.transfer_seconds_max !== undefined && (
            <span>{W.transferTotal(duration(plan.transfer_seconds_max, W))}</span>
          )}
        </div>
      )}
      {show('transfer') && rowsOf(plan.process_increase).length > 0 && (
        <span>{W.planProcesses}: {rowsOf(plan.process_increase).map((p) => `${p.host} +${p.copylogdb ?? 0}/+${p.applylogdb ?? 0}`).join(', ')}</span>
      )}

      {show('paths') && paths.length > 0 && (
        <>
          <Typography variant="h4">{W.planPaths}</Typography>
          <table className="w-full border-collapse" data-testid="ha-plan-paths">
            <thead>
              <tr className="text-left text-slate-500">
                <th className={`${cell} font-medium`}>{W.colNode}</th>
                <th className={`${cell} font-medium`}>{W.colDatabase}</th>
                <th className={`${cell} font-medium`}>{W.colVol}</th>
                <th className={`${cell} font-medium`}>{W.colLog}</th>
                <th className={`${cell} font-medium`}>{W.colLob}</th>
                <th className={`${cell} font-medium`}>{W.colReplLog}</th>
                <th className={`${cell} font-medium`}>{W.colReceive}</th>
              </tr>
            </thead>
            <tbody>
              {paths.map((p) => (
                <tr key={`${p.host}|${p.db}`} className="border-t border-slate-100 dark:border-white/5">
                  <td className={`${cell} font-mono`}>{p.host}</td>
                  <td className={`${cell} font-mono`}>{p.db}</td>
                  {['vol', 'log', 'lob', 'repl_log_home', 'receive'].map((key) => (
                    <td key={key} className={`${cell} font-mono break-all`}>{p[key] || '-'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {show('changes') && (
      <>
      <Typography variant="h4">{W.planChanges}</Typography>
      <table className="w-full border-collapse" data-testid="ha-plan-changes">
        <thead>
          <tr className="text-left text-slate-500">
            <th className={`${cell} font-medium`}>{W.colNode}</th>
            <th className={`${cell} font-medium`}>{W.colFile}</th>
            <th className={`${cell} font-medium`}>{W.colKey}</th>
            <th className={`${cell} font-medium`}>{W.colBefore}</th>
            <th className={`${cell} font-medium`}>{W.colAfter}</th>
          </tr>
        </thead>
        <tbody>
          {ofShown(plan.changes).map((c) => (
            <tr key={`${c.host}|${c.file}|${c.key}`} className="border-t border-slate-100 dark:border-white/5">
              <td className={`${cell} font-mono`}>{c.host}</td>
              <td className={`${cell} font-mono`}>{c.file}</td>
              <td className={`${cell} font-mono`}>{c.key}</td>
              <td className={`${cell} font-mono text-slate-500 break-all`}>{c.before || '-'}</td>
              <td className={`${cell} font-mono break-all`}>{c.after || '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </>
      )}

      {show('steps') && (
      <>
      <Typography variant="h4">{W.planSteps(steps.filter((step) => plan.convert || !isPromoteStep(step)).length)}</Typography>
      {section === 'steps' ? (
        <div className="h-96 overflow-auto rounded border border-slate-200 dark:border-white/10 p-3">
          <StageSteps steps={steps} groups={L.stageGroups} titles={L.stepTitles} promoting={Boolean(plan.convert)} testId="ha-plan-steps" />
        </div>
      ) : (
        <StageSteps steps={steps} groups={L.stageGroups} titles={L.stepTitles} promoting={Boolean(plan.convert)} testId="ha-plan-steps" />
      )}
      </>
      )}
    </div>
  );
}
