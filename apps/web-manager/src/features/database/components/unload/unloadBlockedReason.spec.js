import { describe, expect, it } from 'vitest';
import { checkIntInRange } from '@api-interfaces';
import { unloadBlockedReason } from './unloadBlockedReason';
import { CM } from '../../../../constants/cmLabels';
import { CM_KO } from '../../../../constants/cmLabels.ko';

const ready = { schemaScope: 'all', dataScope: 'selected', selectedTables: ['t1'], targetDirectory: '/out' };
const noIssues = { cachedPages: null, estimateInstances: null };

describe('unloadBlockedReason', () => {
  it('is null when the unload can run', () => {
    expect(unloadBlockedReason(ready, noIssues, CM)).toBeNull();
    expect(unloadBlockedReason({ ...ready, dataScope: 'none', schemaScope: 'all', selectedTables: [] }, noIssues, CM)).toBeNull();
  });

  it('gives the first reason, in the order the run button checks them', () => {
    const cachedPages = checkIntInRange('0', 1);
    const everything = { schemaScope: 'none', dataScope: 'none', selectedTables: [], targetDirectory: '' };
    expect(unloadBlockedReason(everything, { cachedPages, estimateInstances: null }, CM)).toBe(CM.unloadNeedsScope);
    expect(unloadBlockedReason({ ...everything, dataScope: 'selected' }, noIssues, CM)).toBe(CM.unloadNeedsTables);
    expect(unloadBlockedReason({ ...everything, schemaScope: 'selected', selectedTables: ['t1'] }, noIssues, CM)).toBe(CM.unloadNeedsTargetDirectory);
    expect(unloadBlockedReason(ready, { cachedPages, estimateInstances: null }, CM)).toMatch(new RegExp(`^${CM.numCachedPages}: .+`));
    expect(unloadBlockedReason(ready, { cachedPages: null, estimateInstances: checkIntInRange('x', 1) }, CM)).toMatch(new RegExp(`^${CM.estimatedInstances}: .+`));
  });

  it('says the table list is being read, could not be read, or has no table, before asking for one', () => {
    const noneChosen = { ...ready, selectedTables: [] };
    expect(unloadBlockedReason(noneChosen, noIssues, CM, { tablesLoading: true, noTables: true })).toBe(CM.unloadTablesLoading);
    expect(unloadBlockedReason(noneChosen, noIssues, CM, { noTables: true })).toBe(CM.unloadNoTables);
    expect(unloadBlockedReason(noneChosen, noIssues, CM, { tablesFailed: true, noTables: true })).toBe(CM.tableListLoadFailed);
    expect(unloadBlockedReason(noneChosen, noIssues, CM)).toBe(CM.unloadNeedsTables);
    expect(unloadBlockedReason(ready, noIssues, CM, { tablesLoading: true })).toBeNull();
  });

  it('speaks the UI language', () => {
    expect(unloadBlockedReason({ ...ready, targetDirectory: '' }, noIssues, CM_KO)).toBe(CM_KO.unloadNeedsTargetDirectory);
  });
});
