import { describe, expect, it } from 'vitest';
import {
  resourcePanelHost, RESOURCE_PANEL_NONE, RESOURCE_PANEL_SELECTED, RESOURCE_PANEL_NOT_CONNECTED, RESOURCE_PANEL_LOGGING_IN,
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
