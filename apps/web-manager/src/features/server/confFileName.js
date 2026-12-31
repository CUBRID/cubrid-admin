/**
 * The file name shown for a config editor's confname (tab, toolbar, messages).
 * cm.conf, cubrid_ha.conf and databases.txt show their real names, as in the
 * menu; cubrid.conf keeps the confname it has always shown.
 */
const FILE_NAMES = { cmconf: 'cm.conf', haconf: 'cubrid_ha.conf', databases: 'databases.txt' };

export const confFileName = (confname) => FILE_NAMES[confname] ?? confname;
