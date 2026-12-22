/** The node's role in a heartbeat list answer (its own entry in hanodelist, else currentnodestate), lower case; null if none. */
export function nodeRoleOf(hb) {
  const current = hb?.currentnode?.trim();
  const nodes = (Array.isArray(hb?.hanodelist) ? hb.hanodelist : []).flatMap((block) => (Array.isArray(block?.node) ? block.node : []));
  const own = current ? nodes.find((n) => n?.hostname === current)?.state : undefined;
  const role = String(own || hb?.currentnodestate || '').trim().toLowerCase();
  return role || null;
}
