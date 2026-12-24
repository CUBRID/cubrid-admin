import React from 'react';
import { Icon } from '../../../components/ds/foundation/Icon';
import { useCM } from '../../../constants/useCM';

/**
 * The common keys of cubrid_ha.conf compared with the other nodes' files
 * (warning only). `rows`: [{ name, status, keys? }], status one of
 * same | different | unregistered | notConnected | readFailed | reading.
 */
export default function HaCommonCompare({ rows }) {
  const CM = useCM();
  const C = CM.haCommonCompare;
  if (!rows || rows.length === 0) return null;
  const allSame = rows.every((r) => r.status === 'same');
  const text = (r) => {
    if (r.status === 'same') return C.same;
    if (r.status === 'different') return C.different(r.keys.join(', '));
    if (r.status === 'reading') return C.reading;
    return C.notCompared(C[r.status]);
  };
  const tone = allSame
    ? 'border-emerald-300/60 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-900 dark:text-emerald-100'
    : 'border-amber-300/60 bg-amber-50 dark:bg-amber-500/10 text-amber-900 dark:text-amber-100';
  return (
    <div data-testid="ha-common-compare" className={`shrink-0 flex items-start gap-3 px-4 py-2 border-b text-13 ${tone}`}>
      <Icon name={allSame ? 'check_circle' : 'warning'} size="sm" className="mt-0.5 shrink-0" />
      <div className="flex-1 flex flex-col gap-0.5">
        <span className="font-semibold">{allSame ? C.allSame : C.title}</span>
        {!allSame && rows.map((r) => (
          <span key={r.name} data-testid={`ha-common-compare-${r.name}`} data-status={r.status}>{`${r.name}: ${text(r)}`}</span>
        ))}
      </div>
    </div>
  );
}
