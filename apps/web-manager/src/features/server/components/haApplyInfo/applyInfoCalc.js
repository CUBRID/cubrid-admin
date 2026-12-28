// POC (HA applyinfo): values worked out from CMS's gethaapplyinfo all answers.
// The engine gives no estimated delay from a single run (design 3.3, 5.4):
// it is worked out here from two answers, as the engine does with -i:
// rate = pages moved / seconds between the two, estimate = pages behind / rate.

/** The page of an LSA string "page|offset" (null when there is none). */
export function lsaPage(lsa) {
  if (typeof lsa !== 'string' || !lsa.includes('|')) return null;
  const page = Number(lsa.split('|')[0]);
  return Number.isFinite(page) ? page : null;
}

const pages = (delay) => {
  const n = Number(delay?.delayed_log_page_count);
  return delay && delay.delayed_log_page_count !== null && Number.isFinite(n) ? n : null;
};

/** The key of a database × peer pair. */
export const pairKey = (dbname, node) => `${dbname}|${node}`;

/**
 * Seconds behind for copy and apply: the engine's value when it gives one,
 * else from the page progress between `prev` and `cur` (the pair's entries
 * in two answers) over `seconds`. 0 when nothing is behind, Infinity when
 * pages are behind and nothing moved, null when it cannot be told yet.
 */
export function estimateDelays(prev, cur, seconds) {
  const one = (delay, pagePrev, pageCur) => {
    if (delay?.estimated_delay_sec !== null && delay?.estimated_delay_sec !== undefined) return Number(delay.estimated_delay_sec);
    const behind = pages(delay);
    if (behind === null) return null;
    if (behind === 0) return 0;
    if (pagePrev === null || pageCur === null || !(seconds > 0)) return null;
    const rate = (pageCur - pagePrev) / seconds;
    return rate > 0 ? behind / rate : Infinity;
  };
  return {
    copySec: one(cur?.copy_delay, lsaPage(prev?.copied_active?.eof_lsa), lsaPage(cur?.copied_active?.eof_lsa)),
    applySec: one(
      cur?.apply_delay,
      lsaPage(prev?.applied?.last_committed_lsa ?? prev?.applied?.final_lsa),
      lsaPage(cur?.applied?.last_committed_lsa ?? cur?.applied?.final_lsa)
    ),
  };
}

/** How far behind reads: 'ok', 'warn' or 'bad', by pages behind and seconds behind. */
export function delayLevel(delay, sec) {
  const behind = pages(delay) ?? 0;
  if (sec === Infinity || (sec !== null && sec >= 60) || behind >= 1000) return 'bad';
  if ((sec !== null && sec >= 5) || behind >= 10) return 'warn';
  return 'ok';
}

/** A section of the answer (an object of values) as [label, text] rows; time values show their text. */
export function sectionRows(section) {
  if (!section || typeof section !== 'object') return [];
  return Object.entries(section).map(([key, value]) => {
    if (value && typeof value === 'object') {
      if ('text' in value) return [key, value.text ?? ''];
      return [key, JSON.stringify(value)];
    }
    return [key, value === null || value === undefined ? '-' : String(value)];
  });
}
