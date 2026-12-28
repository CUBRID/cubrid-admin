import React from 'react';
import { Button } from '../../../../components/ds/foundation/Button';
import { useCM } from '../../../../constants/useCM';

/**
 * The parts of one wizard step shown one at a time (a job's steps or its log, a result's summary or its details):
 * a button per part, the one shown pressed. `views`: the parts' keys, in order; `labels`: { key: text } (the job's
 * parts have their own by default). Test ids: the group `${testId}s`, each button `${testId}-<key>`.
 */
export default function HaSubViewTabs({ view, onView, views, labels, testId = 'ha-job-view' }) {
  const L = useCM().haSlavePoc;
  const text = labels ?? { steps: L.jobViewSteps, log: L.jobViewLog, summary: L.jobViewSummary, details: L.jobViewDetails };
  return (
    <div className="flex items-center gap-2" role="group" data-testid={`${testId}s`}>
      {views.map((key) => (
        <Button
          key={key}
          size="sm"
          variant={view === key ? 'primary' : 'secondary'}
          onClick={() => onView(key)}
          aria-pressed={view === key}
          data-active={view === key ? 'true' : 'false'}
          data-testid={`${testId}-${key}`}
        >
          {text[key] ?? key}
        </Button>
      ))}
    </div>
  );
}
