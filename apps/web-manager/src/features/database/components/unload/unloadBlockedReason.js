import { inputIssueText } from '../../inputIssueText';

/**
 * The first reason the unload cannot run yet, in the order the run button
 * checks them; null when it can run.
 */
export function unloadBlockedReason(formData, numberIssues, CM) {
  if (formData.schemaScope === 'none' && formData.dataScope === 'none') return CM.unloadNeedsScope;
  const hasSelectedScope = formData.schemaScope === 'selected' || formData.dataScope === 'selected';
  if (hasSelectedScope && formData.selectedTables.length === 0) return CM.unloadNeedsTables;
  if (!formData.targetDirectory) return CM.unloadNeedsTargetDirectory;
  if (numberIssues?.cachedPages) return `${CM.numCachedPages}: ${inputIssueText(numberIssues.cachedPages, CM)}`;
  if (numberIssues?.estimateInstances) return `${CM.estimatedInstances}: ${inputIssueText(numberIssues.estimateInstances, CM)}`;
  return null;
}
