import React from 'react';

/**
 * The parts of one wizard step shown one at a time (a job's steps or its log, a result's summary or its details),
 * drawn as tabs: a button per part, the one shown underlined. `views`: the parts' keys, in order; `labels`:
 * { key: text } (a key without one shows itself). Test ids: the group `${testId}s`, each button `${testId}-<key>`.
 */
export default function HaSubViewTabs({ view, onView, views, labels, testId = 'ha-job-view' }) {
  const text = labels ?? {};
  return (
    <div className="flex flex-wrap items-center gap-x-1 border-b border-slate-200 dark:border-white/10" role="group" data-testid={`${testId}s`}>
      {views.map((key) => (
        <button
          key={key}
          type="button"
          onClick={() => onView(key)}
          aria-pressed={view === key}
          data-active={view === key ? 'true' : 'false'}
          data-testid={`${testId}-${key}`}
          className={`-mb-px border-b-2 px-3.5 py-2 text-14 font-semibold transition-colors ${view === key
            ? 'border-amber-500 text-slate-900 dark:text-white'
            : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'}`}
        >
          {text[key] ?? key}
        </button>
      ))}
    </div>
  );
}
