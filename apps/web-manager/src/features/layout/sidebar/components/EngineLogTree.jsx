import { useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector, shallowEqual } from 'react-redux';
import { dbKey } from '../../../database/dbKey';
import { setSelectedBroker, setSelectedBrokerSubItem } from '../../../broker/brokerSlice';
import { openTab } from '../../layoutSlice';
import { brokerApi } from '../../../broker/brokerApi';
import { requestErrorText } from '../../../../infrastructure/errors/serverErrorText';
import { TreeNode } from '../../../../components/domain/tree/TreeNode';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { Icon } from '../../../../components/ds/foundation/Icon';
import { useCM } from '../../../../constants/useCM';
import { useLatestRef } from '../../../../infrastructure/hooks/useLatestRef';

// The groups of GET /:hostUid/log/engine, in the order shown. The two HA
// groups are left out when the host has none of their files (no HA there).
const GROUPS = [
  { key: 'copylogdb', label: 'engineLogCopylogdb', icon: 'content_copy', haOnly: true },
  { key: 'applylogdb', label: 'engineLogApplylogdb', icon: 'playlist_add_check', haOnly: true },
  { key: 'master', label: 'engineLogMaster', icon: 'monitor_heart' },
  { key: 'ddlAudit', label: 'engineLogDdlAudit', icon: 'policy' },
  { key: 'client', label: 'engineLogClient', icon: 'terminal' },
];

/**
 * The engine's own logs in $CUBRID/log (copylogdb, applylogdb, cub_master,
 * DDL audit, utilities and clients). The list is read each time the node is
 * opened, not while the host is disconnected; a file opens in the log viewer,
 * which reads these in pages only. A database's own files are shown only
 * while the user is logged in to it (the server leaves the others out too).
 */
export default function EngineLogTree({ hostUid }) {
  const CM = useCM();
  const dispatch = useDispatch();
  const selected = useSelector((state) => state.broker.selectedBrokerSubItem);
  const loggedInDatabases = useSelector((state) => state.database?.loggedInDatabases, shallowEqual) || [];
  const authorizedHosts = useSelector((state) => state.host?.authorizedHosts, shallowEqual) || [];
  const reconnectQueue = useSelector((state) => state.host?.reconnectQueue, shallowEqual) || [];
  const hostConnected = authorizedHosts.includes(hostUid) && !reconnectQueue.includes(hostUid);
  const visible = (file) => !file.db || loggedInDatabases.includes(dbKey(hostUid, file.db));
  const [list, setList] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  // A read in flight, and whether the logins changed while it was: its
  // answer may then follow the old logins, so the list is read again once it
  // ends. Refs, not state: the read ends before the next render.
  const inFlight = useRef(false);
  const readAgain = useRef(false);

  const load = async (open) => {
    if (open === false || inFlight.current || !hostConnected) return;
    inFlight.current = true;
    setLoading(true);
    setError(null);
    try {
      setList(await brokerApi.getEngineLogs(hostUid));
    } catch (err) {
      setError(requestErrorText(err));
    } finally {
      inFlight.current = false;
      setLoading(false);
      if (readAgain.current) {
        readAgain.current = false;
        void reload.current(true);
      }
    }
  };
  const reload = useLatestRef(load);

  // A login or logout changes which databases' files the server lists: read
  // the list again if it was already shown (not on the first render), or
  // once the read in flight ends.
  const loginKeys = loggedInDatabases.filter((key) => key.startsWith(`${hostUid}:`)).sort().join('|');
  const shownLogins = useRef(loginKeys);
  useEffect(() => {
    if (shownLogins.current === loginKeys) return;
    shownLogins.current = loginKeys;
    if (inFlight.current) readAgain.current = true;
    else if (list) void reload.current(true);
  }, [loginKeys, list, reload]);

  const select = (item) => {
    dispatch(setSelectedBroker(null));
    dispatch(setSelectedBrokerSubItem(item));
  };

  const empty = (
    <div className="px-10 py-3 opacity-60 flex items-center gap-2">
      <Icon name="block" size="xs" weight={300} />
      <Typography variant="caption" className="italic font-bold uppercase tracking-widest text-10">{CM.emptyListLabel}</Typography>
    </div>
  );

  return (
    <TreeNode
      id="engine-logs"
      label={CM.engineLogs}
      icon="memory"
      level={1}
      isActive={selected === 'log-engine-root'}
      hasChildren={true}
      isLoading={loading}
      onToggle={load}
      onSelect={() => select('log-engine-root')}
    >
      {error && <div role="alert" className="px-10 py-3 text-sm text-rose-500">{error}</div>}
      {list && GROUPS.filter((group) => !group.haOnly || (list[group.key] ?? []).some(visible)).map((group) => {
        const files = (list[group.key] ?? []).filter(visible);
        return (
          <TreeNode
            key={group.key}
            id={`engine-logs-${group.key}`}
            label={CM[group.label]}
            icon={group.icon}
            level={2}
            isActive={selected === `log-engine-${group.key}`}
            hasChildren={true}
            onSelect={() => select(`log-engine-${group.key}`)}
          >
            {files.map((file) => (
              <TreeNode
                key={file.path}
                label={file.name}
                icon="description"
                level={3}
                isActive={selected === file.path}
                onSelect={() => select(file.path)}
                onDoubleClick={() => dispatch(openTab(`enginelog:${hostUid}:${file.path}`))}
              />
            ))}
            {files.length === 0 && empty}
          </TreeNode>
        );
      })}
    </TreeNode>
  );
}
