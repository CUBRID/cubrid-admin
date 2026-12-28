import { usePollingRefresh } from '../../../infrastructure/hooks/usePollingRefresh';
import React, { useState, useMemo, memo } from 'react';
import { useDispatch, useSelector, shallowEqual } from 'react-redux';
import { databaseApi } from '../databaseApi';
import { stillStopped } from '../databaseMonitoringSlice';
import { volumeDirectory } from '../volumePath';
import { openTab } from '../../layout/layoutSlice';
import MonitoringSettingsPopover from '../../user/components/MonitoringSettingsPopover';
import { formatSize } from '../../../infrastructure/utils/format';

import { Icon } from '../../../components/ds/foundation/Icon';
import { Typography } from '../../../components/ds/foundation/Typography';
import { InfoBanner } from '../../../components/ds/foundation/InfoBanner';
import { Card } from '../../../components/ds/layout/Card';
import { Table } from '../../../components/ds/layout/Table';
import { useCM } from '../../../constants/useCM';
import { isLogVolume, pageCount, pagesToSize, volumePageSize } from '../volumePages';
import DbLoginRequiredState from './DbLoginRequiredState';

// ── Helpers ──
const TYPE_BADGE = (val = '') => {
  const t = val.toUpperCase();
  if (t.includes('PERMANENT')) return 'bg-blue-50 text-blue-600 border-blue-200 dark:bg-blue-500/10 dark:text-blue-400 dark:border-blue-500/20';
  if (t.includes('TEMPORARY')) return 'bg-amber-50 text-amber-600 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20';
  if (t.includes('ACTIVE_LOG')) return 'bg-emerald-50 text-emerald-600 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20';
  if (t.includes('ARCHIVE_LOG')) return 'bg-violet-50 text-violet-600 border-violet-200 dark:bg-violet-500/10 dark:text-violet-400 dark:border-violet-500/20';
  return 'bg-slate-50 text-slate-500 border-slate-200 dark:bg-slate-500/10 dark:text-slate-400 dark:border-slate-500/20';
};

const cleanInt = (v) => {
  if (typeof v === 'number') return v;
  if (!v) return 0;
  const cleaned = v.toString().replace(/,/g, '').split(' ')[0];
  return parseInt(cleaned) || 0;
};


const getFreeSeverity = (pct) => {
  if (pct < 10) return 'text-rose-500';
  if (pct < 25) return 'text-amber-500';
  return 'text-emerald-500';
};

const usageSeverity = (pct) => pct > 85 ? 'text-rose-500' : pct > 60 ? 'text-amber-500' : 'text-emerald-500';
const barColor = (pct) => pct > 85 ? 'bg-rose-500' : 'bg-amber-500';

// ── Sub-components (Memoized) ──

const StatusHeader = memo(({ dbname, lastRefreshed, loading, onRefresh, dashboardInterval }) => {
  const CM = useCM();
  return (
  <header className="h-14 px-6 border-b border-slate-100 dark:border-white/4 flex items-center shrink-0 min-w-fit sticky top-0 z-10 bg-white dark:bg-background-dark">
    <div className="flex items-center gap-3 shrink-0">
      <div className="w-9 h-9 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center shrink-0 shadow-sm">
        <Icon name="donut_small" size="sm" weight={300} className="text-amber-500" />
      </div>
      <div>
        <div className="flex items-center gap-2">
          <Typography variant="h1" className="text-15 font-bold text-slate-800 dark:text-slate-100 tracking-tight leading-tight">
            {CM.dbSpaceMonitor}
          </Typography>
          <div className={`px-2 py-0.5 rounded-full border flex items-center gap-1.5 shrink-0 transition-all duration-300 ${dashboardInterval > 0 ? 'bg-emerald-500/10 border-emerald-500/30' : 'bg-slate-100 dark:bg-white/5 border-slate-200 dark:border-white/10'}`}>
            <div className={`w-1 h-1 rounded-full ${dashboardInterval > 0 ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
            <span className={`text-11 font-bold ${dashboardInterval > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'}`}>
              {dashboardInterval > 0 ? CM.live : CM.paused}
            </span>
          </div>
        </div>
        <div className="flex items-center mt-0.5">
          <Typography variant="label" className="text-11 text-slate-400 font-mono tracking-tight leading-none">{dbname}</Typography>
        </div>
      </div>
    </div>
    
    <div className="flex items-center gap-1.5 ml-auto shrink-0">
      <Typography variant="label" className="text-12 text-slate-400 font-mono tracking-tight mr-2 whitespace-nowrap">
        {CM.syncedAt(lastRefreshed.toLocaleTimeString('en-US', { hour12: true }))}
      </Typography>
      <button
        onClick={onRefresh}
        disabled={loading}
        className={`w-9 h-9 flex items-center justify-center rounded-lg border transition-all active:scale-[0.98]
          ${loading
            ? 'bg-slate-100 dark:bg-white/5 text-slate-300 dark:text-slate-600 border-slate-200 dark:border-white/5 cursor-not-allowed opacity-50'
            : 'bg-slate-50 dark:bg-white/[0.03] border-slate-200 dark:border-white/10 text-slate-400 hover:text-amber-600 dark:hover:text-amber-500 hover:border-amber-500/50 hover:bg-white dark:hover:bg-white/5'}`}
        title={CM.refreshSpaceMetrics}
      >
        <Icon name="refresh" size="19px" weight={300} className={loading ? 'animate-spin' : ''} />
      </button>

      <div className="w-[1px] h-4 bg-slate-200 dark:bg-white/10 mx-0.5" />
      <MonitoringSettingsPopover />
    </div>
  </header>
  );
});

const SummaryCards = memo(({ dbname, data, totals }) => {
  const CM = useCM();
  return (
  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
    <div className="bg-white dark:bg-white/2 border border-slate-200 dark:border-white/5 rounded-sm p-3.5 flex flex-col gap-1.5">
      <Typography variant="label" className="text-11 text-slate-400 font-bold uppercase tracking-widest">{CM.databaseLabel}</Typography>
      <Typography variant="p" className="text-15 font-bold text-slate-700 dark:text-slate-200 font-mono truncate">{data?.dbname || dbname}</Typography>
    </div>
    <div className="bg-white dark:bg-white/2 border border-slate-200 dark:border-white/5 rounded-sm p-3.5 flex flex-col gap-1">
      <Typography variant="label" className="text-11 text-slate-400 font-bold uppercase tracking-widest">{CM.usedLabel}</Typography>
      <Typography variant="p" className="text-base font-black text-slate-700 dark:text-slate-100 font-mono leading-none">{formatSize(totals?.used)}</Typography>
      <Typography variant="label" className="text-11 text-slate-400">{CM.ofSizeLabel(formatSize(totals?.total))}</Typography>
    </div>
    <div className="bg-white dark:bg-white/2 border border-slate-200 dark:border-white/5 rounded-sm p-3.5 flex flex-col gap-1">
      <Typography variant="label" className="text-11 text-slate-400 font-bold uppercase tracking-widest">{CM.freeLabel}</Typography>
      <Typography variant="p" className="text-base font-black text-emerald-500 font-mono leading-none">{formatSize(totals?.free)}</Typography>
      <Typography variant="label" className="text-11 text-slate-400">{CM.headroomAvailable}</Typography>
    </div>
    <div className="bg-white dark:bg-white/2 border border-slate-200 dark:border-white/5 rounded-sm p-3.5 flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <Typography variant="label" className="text-11 text-slate-400 font-bold uppercase tracking-widest">{CM.usageLabel}</Typography>
        <Typography variant="label" className={`text-11 font-black font-mono ${usageSeverity(totals?.pct || 0)}`}>{(totals?.pct || 0).toFixed(1)}%</Typography>
      </div>
      <div className="w-full h-1 bg-slate-100 dark:bg-white/6 overflow-hidden mt-1.5">
        <div
          className={`h-full ${barColor(totals?.pct || 0)} transition-all duration-1000`}
          style={{ width: `${totals?.pct || 0}%` }}
        />
      </div>
      <div className="flex justify-between mt-1">
        <Typography variant="label" className="text-11 text-slate-400 font-mono">PG {Number(data?.pagesize || 0).toLocaleString()} B</Typography>
        <Typography variant="label" className="text-11 text-slate-400 font-mono">LOG {Number(data?.logpagesize || 0).toLocaleString()} B</Typography>
      </div>
    </div>
  </div>
);
});

const getPurposeDisplay = (row) => {
  if (row?.purpose) {
    const p = row.purpose.toString().trim();
    if (p.toUpperCase().includes('DATA') || p.toUpperCase().includes('ARCHIVE')) {
      return p;
    }
    return `${p} DATA`;
  }
  const type = (row?.type || '').toString().toUpperCase();
  if (type.includes('LOG') || type.includes('ACTIVE') || type.includes('ARCHIVE')) {
    return 'ARCHIVE';
  }
  if (type) {
    return `${type} DATA`;
  }
  return '-';
};


const VolumeCategorization = memo(({ hostUid, dbname, dbinfo, pagesize, logpagesize }) => {
  const CM = useCM();
  // dbinfo's used/free/total_size are page counts (CMS runs spacedb with
  // --size-unit=PAGE), not bytes — convert per row before formatting as a
  // size, using the log page size for log-type rows since CUBRID databases
  // can have a different page size for data vs. the log.
  const bytesPerPage = (row) => cleanInt(isLogVolume(row) ? logpagesize : pagesize) || cleanInt(pagesize);
  const dispatch = useDispatch();

  // CMS's dbinfo summary rows use single-word "type" (PERMANENT/TEMPORARY)
  // plus a separate "purpose" field to distinguish a permanent database's
  // temp-purpose volumes (Permanent_TemporaryData) from its regular data
  // volumes (Permanent_PermanentData) — both rows have type === 'PERMANENT',
  // so purpose must be checked too, or the two rows are indistinguishable.
  const handleOpenCategory = (type, purpose) => {
    let category = 'Permanent_PermanentData';
    const t = (type || '').toUpperCase();
    const p = (purpose || '').toUpperCase();
    if (t.includes('ACTIVE')) {
       category = 'Active';
    } else if (t.includes('ARCHIVE')) {
       category = 'Archive';
    } else if (t.includes('TEMPORARY')) {
       category = 'Temporary_TemporaryData';
    } else if (p.includes('TEMPORARY')) {
       category = 'Permanent_TemporaryData';
    }

    dispatch(openTab(`vol_category:${hostUid}:${dbname}:${category}`));
  };

  return (
    <Card
      title={
        <div className="flex items-center gap-1.5">
          <Icon name="layers" size="xs" weight={300} className="text-amber-500" />
          <span className="text-14 font-semibold text-slate-800 dark:text-slate-100">{CM.volumeCategorization}</span>
        </div>
      }
      bodyClassName="p-0"
      collapsible
    >
      <Table
        selectable
        columns={[
          {
            header: CM.type,
            accessor: 'type',
            width: '140px',
            render: (val, row) => (
              <button
                onClick={() => handleOpenCategory(val, row.purpose)}
                className={`px-1.5 py-0.5 rounded-sm text-12 font-bold uppercase tracking-tight border hover:brightness-110 active:scale-95 transition-all text-left ${TYPE_BADGE(val)}`}
              >
                {row.purpose && row.purpose.toUpperCase() !== val?.toUpperCase() ? `${val} / ${row.purpose}` : val}
              </button>
            )
          },
          {
            header: CM.purpose,
            accessor: 'purpose',
            width: '130px',
            render: (_, row) => (
              <span className="text-13 font-semibold text-slate-600 dark:text-slate-300">{getPurposeDisplay(row)}</span>
            )
          },
          { header: CM.qtyLabel, accessor: 'volume_count', className: 'text-center', width: '60px' },
          { header: CM.usedLabel, accessor: 'used_size', render: (val, row) => <span className="font-mono text-13">{formatSize(cleanInt(val) * bytesPerPage(row))}</span> },
          { header: CM.freeLabel, accessor: 'free_size', render: (val, row) => <span className="font-mono text-13 text-slate-400">{formatSize(cleanInt(val) * bytesPerPage(row))}</span> },
          { header: CM.totalLabel, accessor: 'total_size', render: (val, row) => <span className="font-mono text-13 font-bold">{formatSize(cleanInt(val) * bytesPerPage(row))}</span> },
          {
            header: CM.usageLabel,
            accessor: 'pct',
            render: (_, row) => {
              const used = cleanInt(row.used_size);
              const total = cleanInt(row.total_size);
              const pct = total > 0 ? (used / total) * 100 : 0;
              return (
                <div className="flex items-center gap-2">
                  <div className="flex-1 h-1 bg-slate-100 dark:bg-white/4 overflow-hidden">
                    <div className={`h-full ${barColor(pct)}`} style={{ width: `${pct}%` }} />
                  </div>
                  <span className={`text-12 font-bold font-mono w-7 text-right ${usageSeverity(pct)}`}>{pct.toFixed(0)}%</span>
                </div>
              );
            }
          }
        ]}
        data={dbinfo || []}
      />
    </Card>
  );
});

export const VolumeTopology = memo(({ hostUid, dbname, spaceinfo, pagesize, logpagesize }) => {
  const CM = useCM();
  // Page counts are shown as sizes: pages × the volume's page size.
  const sizeOf = (pages, row) => pagesToSize(pages, volumePageSize(row, { pagesize, logpagesize }));
  const dispatch = useDispatch();

  return (
    <Card
      title={
        <div className="flex items-center gap-1.5">
          <Icon name="dataset" size="xs" weight={300} className="text-amber-500" />
          <span className="text-14 font-semibold text-slate-800 dark:text-slate-100">{CM.physicalVolumeTopology}</span>
        </div>
      }
      bodyClassName="p-0"
      collapsible
    >
      <Table
        selectable
        columns={[
          {
            header: CM.volumeLabel,
            accessor: 'spacename',
            width: '140px',
            render: (val) => {
              const name = val?.split(/[/\\]/).pop() || val;
              return (
                <button 
                  onClick={() => dispatch(openTab(`vol_info:${hostUid}:${dbname}:${val}`))}
                  className="flex items-center gap-1.5 min-w-0 group hover:bg-slate-50 dark:hover:bg-white/5 px-2 py-1 rounded transition-colors w-full text-left"
                >
                  <Icon name="draft" size="xs" weight={300} className="text-slate-300 dark:text-slate-600 shrink-0 group-hover:text-amber-500" />
                  <span className="font-mono text-13 font-semibold text-slate-700 dark:text-slate-200 truncate group-hover:text-amber-600 dark:group-hover:text-amber-500" title={val}>{name}</span>
                </button>
              );
            }
          },
          {
            header: CM.type,
            accessor: 'type',
            width: '100px',
            render: (val) => (
              <span className={`px-1 py-0.5 rounded-sm text-12 font-bold uppercase border ${TYPE_BADGE(val)}`}>{val}</span>
            )
          },
          {
            header: CM.purpose,
            accessor: 'purpose',
            width: '120px',
            render: (_, row) => (
              <span className="text-13 font-semibold text-slate-600 dark:text-slate-300">{getPurposeDisplay(row)}</span>
            )
          },
          {
            header: CM.allocationLabel,
            accessor: 'usedpage',
            render: (val, row) => {
              // A log volume has no used/free page count (usedpage is left
              // out), so its share is unknown: "-", not "0 / N, 100% free".
              const usedCount = isLogVolume(row) ? null : pageCount(val);
              if (usedCount === null) {
                return (
                  <span className="text-13 font-mono text-slate-500 dark:text-slate-400">
                    - / {sizeOf(row.totalpage, row)}
                  </span>
                );
              }
              const usedPages = usedCount;
              const totalPages = cleanInt(row.totalpage);
              const freePages = Math.max(0, totalPages - usedPages);
              const freePct = totalPages > 0 ? (freePages / totalPages) * 100 : 0;
              const usedPct = 100 - freePct;
              const isZero = totalPages === 0;
  
              return (
                <div className="flex flex-col gap-0.5 min-w-[130px]">
                  <div className="flex justify-between items-end">
                    <span className="text-13 font-mono text-slate-500 dark:text-slate-400">
                      <span className="text-slate-700 dark:text-slate-200 font-bold">{sizeOf(usedPages, row)}</span> / {sizeOf(totalPages, row)}
                    </span>
                    <span className={`text-12 font-mono font-black ${getFreeSeverity(freePct)} ml-2`}>
                      {isZero ? '0' : freePct.toFixed(1)}% <span className="opacity-50 text-10 font-sans uppercase">{CM.freeBadge}</span>
                    </span>
                  </div>
                  <div className="w-full h-0.5 bg-slate-100 dark:bg-white/4 rounded-full overflow-hidden">
                    <div className={`h-full ${usedPct > 90 ? 'bg-rose-500' : 'bg-amber-500/80'}`} style={{ width: `${isZero ? 0 : usedPct}%` }} />
                  </div>
                </div>
              );
            }
          },
          {
            header: CM.freeLabel,
            accessor: 'freepage',
            render: (val, row) => {
              if (val != null && typeof val === 'string' && val.trim() === '') {
                return <span className="font-mono text-13 text-slate-400">-</span>;
              }
              if (isLogVolume(row)) {
                return <span className="font-mono text-13 text-slate-400">-</span>;
              }
              const totalPages = cleanInt(row.totalpage);
              const usedPages = cleanInt(row.usedpage);
              const freePages = val != null && val !== '' ? cleanInt(val) : Math.max(0, totalPages - usedPages);
              return <span className="font-mono text-13 text-slate-400">{sizeOf(freePages, row)}</span>;
            }
          },
          {
            header: CM.totalLabel,
            accessor: 'totalpage',
            render: (val, row) => <span className="font-mono text-13 font-bold">{sizeOf(val, row)}</span>
          },
          {
            header: CM.date,
            accessor: 'date',
            width: '90px',
            render: (val) => <span className="font-mono text-12 text-slate-500 dark:text-slate-400">{val || '-'}</span>
          },
          { 
            header: CM.path, 
            accessor: 'location',
            render: (_, row) => {
              const folder = volumeDirectory(row);
              return (
                <div className="flex items-center gap-1 group min-w-0">
                  <Icon name="folder" size="xs" weight={300} className="text-slate-300 dark:text-slate-600 shrink-0 group-hover:text-amber-500/50 transition-colors" />
                  <span className="text-12 text-slate-400 font-mono truncate" title={folder}>{folder.trim()}</span>
                </div>
              );
            }
          }
        ]}
        data={spaceinfo || []}
      />
    </Card>
  );
});

// File sizes come in pages of the data volumes (pagesize).
const FileSpaceUsage = memo(({ fileinfo, pagesize }) => {
  const CM = useCM();
  return (
  <Card
    title={
      <div className="flex items-center gap-1.5">
        <Icon name="analytics" size="xs" weight={300} className="text-amber-500" />
        <span className="text-14 font-semibold text-slate-800 dark:text-slate-100">{CM.fileSpaceUsage}</span>
      </div>
    }
    bodyClassName="p-0"
  >
    <Table
      selectable
      columns={[
        { header: CM.dataTypeLabel, accessor: 'data_type' },
        { header: CM.qtyLabel, accessor: 'file_count', className: 'text-center' },
        { header: CM.usedLabel, accessor: 'used_size', className: 'text-right', render: (val) => <span className="font-mono text-13 font-bold">{pagesToSize(val, pagesize)}</span> },
        { header: CM.totalLabel, accessor: 'total_size', className: 'text-right', render: (val) => <span className="font-mono text-13 text-slate-400">{pagesToSize(val, pagesize)}</span> },
      ]}
      data={fileinfo || []}
    />
  </Card>
);
});

const DistributionChart = memo(({ totals }) => {
  const CM = useCM();
  return (
  <div className="bg-white dark:bg-white/2 border border-slate-200 dark:border-white/5 rounded-sm p-4 flex flex-col gap-4 h-full">
    <div className="flex items-center gap-1.5">
      <Icon name="pie_chart" size="xs" weight={300} className="text-amber-500" />
      <Typography variant="p" className="text-14 font-semibold text-slate-800 dark:text-slate-100">{CM.distributionLabel}</Typography>
    </div>

    <div className="flex items-center gap-6 flex-1">
      <div className="relative w-20 h-20 shrink-0">
        <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90">
          <circle cx="50" cy="50" r="38" fill="none" stroke="#e2e8f0" strokeWidth="12" className="dark:opacity-10" />
          <circle
            cx="50" cy="50" r="38"
            fill="none"
            stroke="#ffc107"
            strokeWidth="12"
            strokeDasharray={`${(totals?.pct / 100) * 238.76} 238.76`}
            style={{ transition: 'stroke-dasharray 1s ease-out' }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={`text-base font-black font-mono leading-none ${usageSeverity(totals?.pct || 0)}`}>{(totals?.pct || 0).toFixed(0)}%</span>
          <span className="text-9 text-slate-400 uppercase tracking-widest mt-0.5 font-bold">{CM.usedLabel}</span>
        </div>
      </div>

      <div className="flex-1 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-amber-500" />
            <span className="text-12 text-slate-400 uppercase font-bold tracking-tight">{CM.usedLabel}</span>
          </div>
          <span className="text-13 font-black font-mono text-slate-700 dark:text-slate-200">{formatSize(totals?.used)}</span>
        </div>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-slate-200 dark:bg-white/10" />
            <span className="text-12 text-slate-400 uppercase font-bold tracking-tight">{CM.freeLabel}</span>
          </div>
          <span className="text-13 font-black font-mono text-slate-700 dark:text-slate-200">{formatSize(totals?.free)}</span>
        </div>
      </div>
    </div>
  </div>
);
});


// ── Main Component ──

const Component = function DatabaseSpaceMonitor({ hostUid, dbname }) {
  const CM = useCM();
  const { preferences } = useSelector((state) => state.user, shallowEqual);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const { isManualRefreshing: loading, lastRefreshed, handleRefresh: fetchSpaceInfo, isDbLoggedIn } = usePollingRefresh({
    hostUid,
    dbname,
    tabId: `db_space:${hostUid}:${dbname}`,
    pollingIntervalSeconds: preferences.dashboardInterval,
    // A poll of a stopped database reads nothing (stillStopped); opening or
    // refreshing the screen still reads.
    onFetch: (silent) => async (dispatch, getState) => {
      if (silent && await stillStopped(dispatch, getState, hostUid, dbname)) return;
      try {
        const response = await databaseApi.getVolumeInfo(hostUid, dbname);
        setData(response);
        setError(null);
      } catch (err) {
        setError(err.message || CM.spaceInfoFetchErrorMsg);
      }
    }
  });

  const dbinfo = data?.dbinfo;
  const pagesize = data?.pagesize;
  const logpagesize = data?.logpagesize;
  const totals = useMemo(() => {
    if (!dbinfo) return null;
    // dbinfo's sizes are page counts, not bytes (see VolumeCategorization's
    // comment) — convert each row with its own page size before summing,
    // since a data row and a log row can have different page sizes.
    let total = 0, free = 0;
    dbinfo.forEach(i => {
      const bytesPerPage = cleanInt(isLogVolume(i) ? logpagesize : pagesize) || cleanInt(pagesize);
      total += cleanInt(i.total_size) * bytesPerPage;
      free += cleanInt(i.free_size) * bytesPerPage;
    });
    return { total, free, used: total - free, pct: total > 0 ? ((total - free) / total) * 100 : 0 };
  }, [dbinfo, pagesize, logpagesize]);

  if (!isDbLoggedIn) return <DbLoginRequiredState />;

  // Spinner until the first fetch settles (isManualRefreshing is still false
  // on the first render, before the initial fetch starts).
  if (!data && !error) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-white dark:bg-background-dark gap-3">
        <div className="h-8 w-8 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
        <Typography variant="p" className="text-xs text-slate-400">{CM.analyzingStorage}</Typography>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col h-full bg-white dark:bg-background-dark overflow-hidden select-text text-14">
      <StatusHeader 
        dbname={dbname} 
        lastRefreshed={lastRefreshed} 
        loading={loading} 
        onRefresh={fetchSpaceInfo}
        dashboardInterval={preferences.dashboardInterval}
      />

      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        {error && (
          <InfoBanner variant="danger" title={CM.storageAnalysisError} icon="error">
            {error}
          </InfoBanner>
        )}

        <SummaryCards dbname={dbname} data={data} totals={totals} />
        
        <VolumeCategorization
          hostUid={hostUid}
          dbname={dbname}
          dbinfo={data?.dbinfo}
          pagesize={data?.pagesize}
          logpagesize={data?.logpagesize}
        />
        
        <VolumeTopology 
          hostUid={hostUid} 
          dbname={dbname} 
          spaceinfo={data?.spaceinfo} 
          pagesize={data?.pagesize}
          logpagesize={data?.logpagesize}
        />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <FileSpaceUsage fileinfo={data?.fileinfo} pagesize={data?.pagesize} />
          <DistributionChart totals={totals} />
        </div>
      </div>
    </div>
  );
}

export default React.memo(Component);
