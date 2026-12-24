// The keys a save of cubrid_ha.conf (or cubrid.conf) changed, for the notice after the save that names them
// (haSaveChanges).

const lines = (text) => String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));

/**
 * A value as the engine reads it (ini_parse_line): what a leading double or single quote opens, up to the next
 * same quote; otherwise up to the first ';' or '#' (a comment). Trimmed; "" and '' are empty.
 */
export function engineValue(raw) {
  const v = String(raw ?? '').trim();
  const quoted = /^"([^"]+)/.exec(v) ?? /^'([^']+)/.exec(v);
  if (quoted) return quoted[1].trim();
  const plain = /^[^;#]*/.exec(v)[0].trim();
  return plain === '""' || plain === "''" ? '' : plain;
}

/**
 * cubrid_ha.conf (and cubrid.conf) as { key: value }: `key=value` lines, the value as the engine reads it
 * (engineValue: no comment, no quotes); a key under a section other than [common] is named `[section] key`. The
 * last value of a key counts, as the engine reads it.
 */
export function confValues(text) {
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
    values.set(section ? `[${section}] ${key}` : key, engineValue(line.slice(eq + 1)));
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
