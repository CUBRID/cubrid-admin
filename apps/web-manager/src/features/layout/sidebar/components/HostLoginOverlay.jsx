import React from 'react';
import { Typography } from '../../../../components/ds/foundation/Typography';
import { useCM } from '../../../../constants/useCM';

// Covers the Resources panel while a host logs in.
export default function HostLoginOverlay() {
  const CM = useCM();
  return (
    <div className="absolute inset-0 bg-white/80 dark:bg-bk-side z-210 flex flex-col items-center justify-center p-6 text-center animate-in fade-in duration-200">
      <div className="size-16 border-4 border-bk-yellow/10 border-t-bk-yellow rounded-full animate-spin mb-6 shadow-[0_0_15px_rgba(255,193,7,0.2)]"></div>
      <Typography variant="p" className="text-sm font-bold text-slate-900 dark:text-bk-yellow tracking-wide">{CM.hostLoginTitle}</Typography>
      <Typography variant="caption" className="text-slate-500 mt-1 dark:text-slate-400">{CM.establishingSession}</Typography>
    </div>
  );
}
