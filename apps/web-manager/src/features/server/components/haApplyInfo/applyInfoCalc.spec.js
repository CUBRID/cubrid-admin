import { expect, it } from 'vitest';
import { delayLevel, estimateDelays, lsaPage, sectionRows } from './applyInfoCalc';

it('reads the page of an LSA', () => {
  expect(lsaPage('121|16')).toBe(121);
  expect(lsaPage(null)).toBeNull();
  expect(lsaPage('x')).toBeNull();
});

it('works out the seconds behind from two reads, as the engine does', () => {
  const prev = { copied_active: { eof_lsa: '100|0' }, applied: { last_committed_lsa: '90|0' } };
  const cur = {
    copied_active: { eof_lsa: '110|0' }, applied: { last_committed_lsa: '95|0' },
    copy_delay: { delayed_log_page_count: '20', estimated_delay_sec: null },
    apply_delay: { delayed_log_page_count: '0', estimated_delay_sec: null },
  };
  // copy: 10 pages in 5 s = 2 pages/s, 20 behind = 10 s; apply: nothing behind = 0
  expect(estimateDelays(prev, cur, 5)).toEqual({ copySec: 10, applySec: 0 });
  // first read: cannot be told yet
  expect(estimateDelays(undefined, cur, 0)).toEqual({ copySec: null, applySec: 0 });
  // behind and nothing moved: stalled
  expect(estimateDelays(cur, cur, 5).copySec).toBe(Infinity);
  // the engine's own value wins
  expect(estimateDelays(prev, { ...cur, copy_delay: { delayed_log_page_count: '20', estimated_delay_sec: 3 } }, 5).copySec).toBe(3);
});

it('says how far behind by pages and seconds', () => {
  expect(delayLevel({ delayed_log_page_count: '0' }, 0)).toBe('ok');
  expect(delayLevel({ delayed_log_page_count: '12' }, 1)).toBe('warn');
  expect(delayLevel({ delayed_log_page_count: '1' }, 70)).toBe('bad');
  expect(delayLevel({ delayed_log_page_count: '1' }, Infinity)).toBe('bad');
});

it('lists a section with time values as their text', () => {
  expect(sectionRows({ a: '1', t: { text: '10:11 AM', iso: 'x' }, n: null })).toEqual([['a', '1'], ['t', '10:11 AM'], ['n', '-']]);
});
