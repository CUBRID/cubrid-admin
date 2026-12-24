import React from 'react';
import { Icon } from '../../../components/ds/foundation/Icon';
import { useCM } from '../../../constants/useCM';

// What the app covers, on the home screen. Plain text, not controls: no
// frame, fill or hover, so nothing here looks like it can be clicked.
export default function HomeFeatureList() {
  const CM = useCM();
  return (
    <ul className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 cursor-default select-none" data-testid="home-feature-list">
      {[
        { icon: 'dns', label: CM.hostManagement },
        { icon: 'storage', label: CM.volumeMonitor },
        { icon: 'analytics', label: CM.performance },
        { icon: 'lock', label: CM.lockInfo },
      ].map((f) => (
        <li key={f.label} className="flex items-center gap-1.5">
          <Icon name={f.icon} size="14px" weight={300} className="text-slate-400 dark:text-slate-500" />
          <span className="text-13 text-slate-500 dark:text-slate-400 font-medium">{f.label}</span>
        </li>
      ))}
    </ul>
  );
}
