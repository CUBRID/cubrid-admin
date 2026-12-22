import { HA_COMMON_KEYS } from '@api-interfaces';
import { confValues } from '../host/components/haRestart/confChangedKeys';
import { findHostMatchingHaPeer, hostMatchesHaPeer } from '../host/haPeerUtils';

/** The common keys (HA_COMMON_KEYS) whose value in `other` differs from `own` (cubrid_ha.conf texts). */
export function commonKeysDiffering(own, other) {
  const a = confValues(own);
  const b = confValues(other);
  return HA_COMMON_KEYS.filter((key) => a.get(key) !== b.get(key));
}

/** The nodes of a heartbeat list answer (hanodelist blocks), and the name of the node that answered. */
export function heartbeatNodes(hb) {
  const nodes = (Array.isArray(hb?.hanodelist) ? hb.hanodelist : []).flatMap((block) => (Array.isArray(block?.node) ? block.node : []));
  return { nodes: nodes.filter((n) => n?.hostname), current: hb?.currentnode?.trim() || null };
}

/**
 * The other HA nodes of a host, each with how it can be compared:
 * { node, name, hostUid?, status: 'compare' | 'unregistered' | 'notConnected' }.
 * A node is matched to a registered host by its address. The host's own node is left out: the one named
 * `currentNode` (the heartbeat list's currentnode), else the one matching the host's address.
 */
export function haPeersToCompare({ hostUid, hosts, authorizedHosts, haNodes, currentNode = null }) {
  const self = hosts.find((h) => h.uid === hostUid);
  const isSelf = (node) => (currentNode ? node.hostname === currentNode : Boolean(self && hostMatchesHaPeer(self, node)));
  return (haNodes ?? [])
    .filter((node) => !isSelf(node))
    .map((node) => {
      const name = node.hostname || node.ip;
      const host = findHostMatchingHaPeer(hosts, node, hostUid);
      if (!host) return { node, name, status: 'unregistered' };
      if (!authorizedHosts.includes(host.uid)) return { node, name, hostUid: host.uid, status: 'notConnected' };
      return { node, name, hostUid: host.uid, status: 'compare' };
    });
}
