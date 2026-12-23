import { describe, expect, it } from 'vitest';
import {
  resourcePanelHost, hostToSelectAfterBatch, RESOURCE_PANEL_NONE, RESOURCE_PANEL_SELECTED, RESOURCE_PANEL_NOT_CONNECTED, RESOURCE_PANEL_LOGGING_IN,
} from './resourcePanelHost';

const panel = (state) => resourcePanelHost({ authorizedHosts: ['a'], loggingInHosts: [], ...state });

describe('what the Resources panel shows', () => {
  it('shows the selected host while it is the highlighted one too', () => {
    expect(panel({ selectedHostUid: 'a', highlightedHostUid: 'a' })).toEqual({ kind: RESOURCE_PANEL_SELECTED, hostUid: 'a' });
    expect(panel({ selectedHostUid: 'a', highlightedHostUid: null })).toEqual({ kind: RESOURCE_PANEL_SELECTED, hostUid: 'a' });
  });

  it('shows a highlighted host that is not connected as such, not the previous host', () => {
    expect(panel({ selectedHostUid: 'a', highlightedHostUid: 'b' })).toEqual({ kind: RESOURCE_PANEL_NOT_CONNECTED, hostUid: 'b' });
  });

  it('also with no host selected yet', () => {
    expect(panel({ selectedHostUid: null, highlightedHostUid: 'b' })).toEqual({ kind: RESOURCE_PANEL_NOT_CONNECTED, hostUid: 'b' });
  });

  it('shows the login of the highlighted host while it logs in', () => {
    expect(panel({ selectedHostUid: 'a', highlightedHostUid: 'b', loggingInHosts: ['b'] }))
      .toEqual({ kind: RESOURCE_PANEL_LOGGING_IN, hostUid: 'b' });
  });

  it('shows nothing with no host', () => {
    expect(panel({ selectedHostUid: null, highlightedHostUid: null })).toEqual({ kind: RESOURCE_PANEL_NONE, hostUid: null });
  });
});

describe('the host to select after a batch login', () => {
  const after = (state, results) => hostToSelectAfterBatch({ selectedHostUid: 'a', highlightedHostUid: 'b', ...state, results });

  it('is the highlighted host when the batch connected it, or found it connected', () => {
    expect(after({}, [{ uid: 'b', status: 'connected' }])).toBe('b');
    expect(after({}, [{ uid: 'b', status: 'skipped' }])).toBe('b');
  });

  it('is none when the highlighted host is not connected, not in the batch, or selected already', () => {
    expect(after({}, [{ uid: 'b', status: 'failed' }])).toBeNull();
    expect(after({}, [{ uid: 'c', status: 'connected' }])).toBeNull();
    expect(after({ highlightedHostUid: 'a' }, [{ uid: 'a', status: 'connected' }])).toBeNull();
    expect(after({ highlightedHostUid: null }, [{ uid: 'b', status: 'connected' }])).toBeNull();
    expect(after({}, undefined)).toBeNull();
  });
});
