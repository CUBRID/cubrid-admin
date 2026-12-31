import React from 'react';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Input } from '../../../../components/ds/forms/Input';
import { RadioGroup } from '../../../../components/ds/forms/Radio';
import { DataTable, Group, KV, Notice, Pairs, Pick, State } from './haParts';

// The HA add-nodes wizard's own steps as they are drawn: the target, the options, what the request holds. What they
// show and change is the wizard's state.

const MONO = 'font-mono break-all';
const listText = (names, none) => (Array.isArray(names) && names.length ? names.join(', ') : none);

/**
 * Step one on an HA node: this host in a row, the group's nodes and its HA databases side by side.
 * `ha`: { self, role, nodes }; `dbs`: [{ name, running, haState }]; `notes`: under the host's row (the backup
 * source, why the job cannot run from here).
 */
export function HaTarget({ W, host, ha, masterName, dbs, roleName, pkHint, notes }) {
  return (
    <>
      <Group title={W.host}>
        <DataTable
          columns={[
            { header: W.host, accessor: 'name', render: (name) => <b>{name}</b> },
            { header: W.colAddress, accessor: 'address', cellClassName: MONO },
            { header: W.mode, accessor: 'mode', render: (mode) => <span data-testid="ha-target-mode" data-mode="ha" data-role={ha.role || ''}>{mode}</span> },
            { header: W.haRole, accessor: 'role' },
            { header: W.roleMaster, accessor: 'master', cellClassName: MONO },
          ]}
          data={[{ rowKey: 'host', name: host?.alias || host?.address, address: `${host?.address}:${host?.port}`, mode: W.modeHa, role: roleName[ha.role] ?? ha.role ?? '-', master: masterName || '-' }]}
        />
        {notes}
      </Group>
      <div className="grid grid-cols-2 gap-4">
        <Group title={W.haNodes}>
          <DataTable
            columns={[
              { header: W.colNode, accessor: 'name', cellClassName: MONO, render: (name, row) => <span data-testid={`ha-target-node-${name}`}>{name}{row.self ? ` (${W.thisHost})` : ''}</span> },
              { header: W.role, accessor: 'role', render: (role) => roleName[role] ?? role ?? '-' },
            ]}
            data={[{ name: ha.self, role: ha.role, self: true }, ...ha.nodes].map((row) => ({ ...row, rowKey: row.name }))}
          />
        </Group>
        <Group title={W.haDatabases}>
          <span>{W.haDbNote}</span>
          {dbs.length === 0 ? <span>{W.noHaDatabases}</span> : (
            <DataTable
              columns={[
                { header: W.colDatabase, accessor: 'name', cellClassName: MONO, render: (name) => <span data-testid={`ha-target-db-${name}`}>{name}</span> },
                { header: W.colRunning, accessor: 'running', render: (running) => <State variant={running ? 'emerald' : 'slate'} label={running ? W.running : W.stopped} /> },
                { header: W.colHaState, accessor: 'haState', render: (state) => state || '-' },
              ]}
              data={dbs.map((row) => ({ ...row, rowKey: row.name }))}
            />
          )}
          {pkHint}
        </Group>
      </div>
    </>
  );
}

/**
 * Step one on a single server: the databases to put in HA are picked (a stopped one can be picked too), then what
 * the promotion restarts is shown and agreed.
 * `dbs`: [{ name, running }]; `promo`: convertPlan's lists; `agreed`: { switchOn, otherOn }.
 */
export function SingleTarget({ W, host, dbs, picked, onPick, promo, hasOthers, agreed, onAgree, pkHint }) {
  return (
    <>
      <Group title={W.host}>
        <DataTable
          columns={[
            { header: W.host, accessor: 'name', render: (name) => <b>{name}</b> },
            { header: W.colAddress, accessor: 'address', cellClassName: MONO },
            { header: W.mode, accessor: 'mode', render: (mode) => <span data-testid="ha-target-mode" data-mode="single">{mode}</span> },
          ]}
          data={[{ rowKey: 'host', name: host?.alias || host?.address, address: `${host?.address}:${host?.port}`, mode: W.modeSingle }]}
        />
      </Group>
      <Group title={W.singleDatabases}>
        <span>{W.singlePick}</span>
        {dbs.length === 0 ? <span>{W.noDatabases}</span> : (
          <DataTable
            columns={[
              {
                header: W.colDatabase,
                accessor: 'name',
                cellClassName: 'font-mono',
                render: (name) => (
                  <span data-testid={`ha-target-db-${name}`}>
                    <Checkbox label={name} checked={picked.includes(name)} onChange={onPick(name)} data-testid={`ha-target-db-${name}-pick`} />
                  </span>
                ),
              },
              { header: W.colRunning, accessor: 'running', render: (running) => <State variant={running ? 'emerald' : 'slate'} label={running ? W.running : W.stopped} /> },
            ]}
            data={dbs.map((row) => ({ ...row, rowKey: row.name }))}
          />
        )}
        {pkHint}
      </Group>
      {picked.length > 0 && (
        <>
          <Notice variant="warning" title={W.promoteTitle} data-testid="ha-convert-plan">
            <span>{W.singleWarning}</span>
            <KV
              labelWidth="260px"
              rows={[
                [W.haList, <b key="ha">{promo.haDatabases.join(', ')}</b>],
                [W.restartList, <b key="restart">{listText(promo.restartDatabases, W.none)}</b>],
                hasOthers && [W.otherRestartList, <b key="other">{promo.otherRunningDatabases.join(', ')}</b>],
                [W.singleStayList, listText(promo.singleDatabases, W.none)],
              ]}
            />
          </Notice>
          <Pick label={W.singleConfirm} checked={agreed.switchOn} onChange={(e) => onAgree('switchOn', e.target.checked)} data-testid="ha-convert-confirm" />
          {hasOthers && <Pick label={W.otherConfirm} checked={agreed.otherOn} onChange={(e) => onAgree('otherOn', e.target.checked)} data-testid="ha-convert-other-confirm" />}
        </>
      )}
    </>
  );
}

// How the nodes find IPs by host name, as the script names the two ways.
const NAME_RESOLUTIONS = ['os_hosts', 'cubrid_hosts'];

/**
 * The options, one per row: what it is, its setting, what it does.
 * `options`/`setOption(key, value)`: the wizard's; `single`: a single server's promotion is part of the job;
 * `nameRes`: { picked, auto, decided, fullRestart, locked } (the way picked here, the way the script takes when none
 * is given, what the options' check decided, and no pick for now); `onNameRes(key)`; `limitOk`: the transfer limit as typed is valid.
 */
export function OptionsTable({ W, options, setOption, single, isHaDb, nameRes, onNameRes, limitOk }) {
  const nameLabel = (key) => (
    <span className="inline-flex items-center gap-2">
      {W.nameResOption[key]}
      {nameRes.auto === key && <State label={isHaDb ? W.markCurrent : W.markDefault} />}
    </span>
  );
  const rows = [
    {
      rowKey: 'startHa',
      item: W.startHaItem,
      setting: <Checkbox label="" aria-label={W.startHaItem} checked={options.startHa} onChange={(e) => setOption('startHa', e.target.checked)} data-testid="ha-option-start-ha" />,
      note: W.startHaNote,
    },
    single && {
      rowKey: 'rollbackConvert',
      item: W.rollbackConvertItem,
      setting: <Checkbox label="" aria-label={W.rollbackConvertItem} checked={options.rollbackConvert} onChange={(e) => setOption('rollbackConvert', e.target.checked)} data-testid="ha-option-rollback-convert" />,
      note: W.rollbackConvert,
    },
    {
      rowKey: 'transferLimit',
      item: W.transferItem,
      setting: (
        <span className="flex items-start gap-2" data-testid="ha-transfer-limit">
          <span className="w-28">
            <Input
              size="sm"
              aria-label={W.transferItem}
              value={options.transferLimit}
              onChange={(e) => setOption('transferLimit', e.target.value)}
              inputMode="numeric"
              error={limitOk ? undefined : W.transferLimitInvalid}
              data-testid="ha-transfer-limit-input"
            />
          </span>
          <span className="leading-8">{W.transferUnit}</span>
        </span>
      ),
      note: W.transferLimitNote,
    },
    {
      rowKey: 'nameResolution',
      item: W.nameResTitle,
      setting: (
        <div data-testid="ha-name-resolution" data-picked={nameRes.picked ?? ''}>
          <RadioGroup
            name="ha-name-resolution"
            value={nameRes.picked}
            onChange={onNameRes}
            options={NAME_RESOLUTIONS.map((key) => ({
              value: key,
              label: nameLabel(key),
              // The script has no way back from cubrid_hosts.conf.
              disabled: nameRes.locked || (key === 'os_hosts' && nameRes.auto === 'cubrid_hosts'),
              testId: `ha-name-resolution-${key}`,
            }))}
          />
        </div>
      ),
      note: nameRes.decided && (
        <span data-testid="ha-name-resolution-decided" data-decided={nameRes.decided}>
          {W.nameResDecided(W.nameResOption[nameRes.decided] ?? nameRes.decided)}{nameRes.fullRestart ? ` ${W.nameResRestart}` : ''}
        </span>
      ),
    },
    {
      rowKey: 'serviceHeartbeat',
      item: W.serviceHbTitle,
      setting: (
        <div data-testid="ha-service-heartbeat">
          <RadioGroup
            name="ha-service-heartbeat"
            value={options.serviceHeartbeat ? 'yes' : 'no'}
            onChange={(value) => setOption('serviceHeartbeat', value === 'yes')}
            options={['yes', 'no'].map((key) => ({ value: key, label: W.serviceHbOption[key], testId: `ha-service-heartbeat-${key}` }))}
          />
        </div>
      ),
      note: <>{W.serviceHbNote[options.serviceHeartbeat ? 'yes' : 'no']} {W.serviceHbScope}</>,
    },
  ].filter(Boolean);
  return (
    <Group title={W.stepOptions}>
      <DataTable
        columns={[
          { header: W.colItem, accessor: 'item', width: '330px', cellClassName: 'font-medium' },
          { header: W.colSetting, accessor: 'setting', width: '310px' },
          { header: W.colNote, accessor: 'note' },
        ]}
        data={rows}
      />
    </Group>
  );
}

/**
 * What the request holds, before the plan is asked for: the nodes and the options side by side.
 * `nodes`: [{ name, kind, role, ip }]; `options`: [name, value] pairs.
 */
export function RequestTables({ W, nodes, options }) {
  return (
    <div className="grid grid-cols-2 gap-4">
      <Group title={W.colNode}>
        <DataTable
          columns={[
            { header: W.colNode, accessor: 'name', cellClassName: MONO },
            { header: W.colKind, accessor: 'kind' },
            { header: W.role, accessor: 'role' },
            { header: W.colIp, accessor: 'ip', cellClassName: 'font-mono' },
          ]}
          data={nodes.map((row) => ({ ...row, rowKey: `${row.kind}|${row.name}` }))}
        />
      </Group>
      <Group title={W.stepOptions}>
        <Pairs width="62%" rows={options} />
      </Group>
    </div>
  );
}
