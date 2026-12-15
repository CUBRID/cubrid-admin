// What the Resources panel shows. A click on a host that is not connected
// moves only the host list's highlight, not the selected host, so the panel
// must not keep showing the selected (previous) host's trees then.
export const RESOURCE_PANEL_NONE = 'none';
export const RESOURCE_PANEL_SELECTED = 'selected';
export const RESOURCE_PANEL_NOT_CONNECTED = 'notConnected';
export const RESOURCE_PANEL_LOGGING_IN = 'loggingIn';

/**
 * @returns {{ kind: string, hostUid: string|null }} `selected`: the selected
 * host's trees, as before; `notConnected`: the highlighted host is not
 * connected; `loggingIn`: it is logging in; `none`: no host.
 */
export function resourcePanelHost({ selectedHostUid, highlightedHostUid, authorizedHosts = [], loggingInHosts = [] }) {
  const hostUid = highlightedHostUid ?? selectedHostUid ?? null;
  if (!hostUid) return { kind: RESOURCE_PANEL_NONE, hostUid: null };
  if (hostUid === selectedHostUid || authorizedHosts.includes(hostUid)) {
    return selectedHostUid
      ? { kind: RESOURCE_PANEL_SELECTED, hostUid: selectedHostUid }
      : { kind: RESOURCE_PANEL_NONE, hostUid: null };
  }
  if (loggingInHosts.includes(hostUid)) return { kind: RESOURCE_PANEL_LOGGING_IN, hostUid };
  return { kind: RESOURCE_PANEL_NOT_CONNECTED, hostUid };
}
