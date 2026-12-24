import { inputIssueText } from '../../inputIssueText';

/**
 * The first reason the unload cannot run yet, in the order the run button
 * checks them; null when it can run. With no table chosen, it says the table
 * list is still being read (`tablesLoading`), could not be read
 * (`tablesFailed`) or has no table to choose (`noTables`) before asking for one.
 */
export function unloadBlockedReason(formData, numberIssues, CM, { tablesLoading = false, tablesFailed = false, noTables = false } = {}) {
  if (formData.schemaScope === 'none' && formData.dataScope === 'none') return CM.unloadNeedsScope;
  const hasSelectedScope = formData.schemaScope === 'selected' || formData.dataScope === 'selected';
  if (hasSelectedScope && formData.selectedTables.length === 0) {
    if (tablesLoading) return CM.unloadTablesLoading;
    if (tablesFailed) return CM.tableListLoadFailed;
    if (noTables) return CM.unloadNoTables;
    return CM.unloadNeedsTables;
  }
  if (!formData.targetDirectory) return CM.unloadNeedsTargetDirectory;
  if (numberIssues?.cachedPages) return `${CM.numCachedPages}: ${inputIssueText(numberIssues.cachedPages, CM)}`;
  if (numberIssues?.estimateInstances) return `${CM.estimatedInstances}: ${inputIssueText(numberIssues.estimateInstances, CM)}`;
  return null;
}
