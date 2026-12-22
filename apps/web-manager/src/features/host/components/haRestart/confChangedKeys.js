// POC (HA settings): the keys a save of cubrid_ha.conf or databases.txt changed, kept for a notice after the save
// that names them (not used yet).

const lines = (text) => String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));

/**
 * cubrid_ha.conf (and cubrid.conf) as { key: value }: `key=value` lines; a key under a section other than
 * [common] is named `[section] key`. The last value of a key counts, as the engine reads it.
 */
function confValues(text) {
  const values = new Map();
  let section = '';
  for (const line of lines(text)) {
    const head = /^\[([^\]]*)\]$/.exec(line);
    if (head) {
      section = head[1].trim().toLowerCase() === 'common' ? '' : head[1].trim();
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    values.set(section ? `[${section}] ${key}` : key, line.slice(eq + 1).trim());
  }
  return values;
}

/** databases.txt as { database: its line's fields }. */
function databaseLines(text) {
  const values = new Map();
  for (const line of lines(text)) {
    const fields = line.split(/\s+/);
    values.set(fields[0], fields.slice(1).join(' '));
  }
  return values;
}

/**
 * The keys whose value differs between the text loaded and the text saved (added and removed ones
 * too), as [{ host, file, key }]: `host` is the node the file is on, `file` its name.
 */
export function confChangedKeys({ before, after, host, file }) {
  const read = file === 'databases.txt' ? databaseLines : confValues;
  const a = read(before);
  const b = read(after);
  const keys = [...new Set([...a.keys(), ...b.keys()])].filter((key) => a.get(key) !== b.get(key));
  return keys.map((key) => ({ host, file, key }));
}
