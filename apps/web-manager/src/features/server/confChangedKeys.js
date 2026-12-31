import { parseConfText } from '@api-interfaces';

// The keys a save of cubrid_ha.conf (or cubrid.conf) changed, for the notice after the save that names them
// (haSaveChanges).

/**
 * cubrid_ha.conf (or cubrid.conf) as { name: { section, key, value } }, read as the engine reads it (parseConfText:
 * no comment, no quotes, continued lines joined). A key under a section other than [common] is named
 * `[section] key`. The last value of a key counts, and a line before any section over [common]'s.
 */
function confValues(text) {
  const values = new Map();
  const { sections } = parseConfText(text ?? '');
  const inCommon = (name) => name === null || name === 'common';
  for (const { name, entries } of [...sections.filter((s) => s.name !== null), ...sections.filter((s) => s.name === null)]) {
    for (const entry of entries) {
      const key = entry.key.toLowerCase();
      const section = inCommon(name) ? 'common' : name;
      values.set(section === 'common' ? key : `[${section}] ${key}`, { section, key, value: entry.value });
    }
  }
  return values;
}

/**
 * The keys (`{ section, key }`, `section` 'common' for one before any section) whose value differs between the text
 * loaded and the text saved, added and removed ones too.
 */
export function confChangedKeys({ before, after }) {
  const a = confValues(before);
  const b = confValues(after);
  return [...new Map([...a, ...b])]
    .filter(([name]) => a.get(name)?.value !== b.get(name)?.value)
    .map(([, { section, key }]) => ({ section, key }));
}
