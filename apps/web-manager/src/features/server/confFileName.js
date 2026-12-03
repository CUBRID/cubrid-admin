/**
 * The file name shown for a config editor's confname (tab, toolbar, messages).
 * The two files added later show their real names, as in the menu; the
 * others keep the confname they have always shown.
 */
const FILE_NAMES = { haconf: 'cubrid_ha.conf', databases: 'databases.txt' };

export const confFileName = (confname) => FILE_NAMES[confname] ?? confname;
