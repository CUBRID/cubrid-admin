import { LOAD_COUNT_MIN, LOAD_COUNT_MAX } from '@api-interfaces';
import { Checkbox } from '../../../../components/ds/forms/Checkbox';
import { Input } from '../../../../components/ds/forms/Input';
import { Icon } from '../../../../components/ds/foundation/Icon';
import { useCM } from '../../../../constants/useCM';
import {
  CaDialogField,
  CaDialogFieldGrid,
  CaDialogGroup,
} from '../../../../components/ds/layout/CaDialogLayout';

export default function LoadOptionsSection({ formData, handleCheckBoxChange, handleValueChange }) {
  const CM = useCM();

  return (
    <CaDialogGroup title={CM.loadOption}>
      <CaDialogFieldGrid labelWidth="280px" className="pt-2 gap-y-4">
        {/* Check syntax and load database */}
        <CaDialogField fullWidth>
          <Checkbox
            checked={formData.checkBoxes.checkoption}
            onChange={(e) => handleCheckBoxChange('checkoption', e.target.checked)}
            label={CM.checkSyntaxAndLoad}
          />
        </CaDialogField>

        {/* No log */}
        <CaDialogField fullWidth>
          <Checkbox
            checked={formData.checkBoxes.nolog}
            onChange={(e) => handleCheckBoxChange('nolog', e.target.checked)}
            label={CM.noLog}
          />
          {formData.checkBoxes.nolog && (
            <div role="alert" data-testid="load-nolog-warning" className="mt-2 p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl flex items-center gap-2.5 text-amber-700 dark:text-amber-400 text-xs">
              <Icon name="warning" size="sm" />
              <span>{CM.loadNoLogWarning}</span>
            </div>
          )}
        </CaDialogField>

        {/* Estimated number of instances */}
        <CaDialogField
          label={
            <div className="flex items-center gap-1.5 py-1">
              <Checkbox
                checked={formData.checkBoxes.estimated}
                onChange={(e) => handleCheckBoxChange('estimated', e.target.checked)}
                label={CM.estimatedInstances}
              />
            </div>
          }
        >
          <Input
            type="number"
            min={LOAD_COUNT_MIN}
            max={LOAD_COUNT_MAX}
            step={1}
            aria-label={CM.estimatedInstances}
            value={formData.values.estimated}
            onChange={(e) => handleValueChange('estimated', e.target.value)}
            disabled={!formData.checkBoxes.estimated}
            placeholder="5000"
            className="font-mono text-13"
          />
        </CaDialogField>

        {/* Insertion count for periodic commit */}
        <CaDialogField
          label={
            <div className="flex items-center gap-1.5 py-1">
              <Checkbox
                checked={formData.checkBoxes.period}
                onChange={(e) => handleCheckBoxChange('period', e.target.checked)}
                label={CM.insertionCountPeriodicCommit}
              />
            </div>
          }
        >
          <Input
            type="number"
            min={LOAD_COUNT_MIN}
            max={LOAD_COUNT_MAX}
            step={1}
            aria-label={CM.insertionCountPeriodicCommit}
            value={formData.values.period}
            onChange={(e) => handleValueChange('period', e.target.value)}
            disabled={!formData.checkBoxes.period}
            placeholder="10000"
            className="font-mono text-13"
          />
        </CaDialogField>

        {/* Don't use OID */}
        <CaDialogField fullWidth>
          <Checkbox
            checked={formData.checkBoxes.oiduse}
            onChange={(e) => handleCheckBoxChange('oiduse', e.target.checked)}
            label={CM.dontUseOid}
          />
        </CaDialogField>

        {/* Don't update statistics */}
        <CaDialogField fullWidth>
          <Checkbox
            checked={formData.checkBoxes.statisticsuse}
            onChange={(e) => handleCheckBoxChange('statisticsuse', e.target.checked)}
            label={CM.dontUpdateStatistics}
          />
        </CaDialogField>

        {/* Using error control file */}
        <CaDialogField
          label={
            <div className="flex items-center gap-1.5 py-1">
              <Checkbox
                checked={formData.checkBoxes.errorcontrolfile}
                onChange={(e) => handleCheckBoxChange('errorcontrolfile', e.target.checked)}
                label={CM.usingErrorControlFile}
              />
            </div>
          }
        >
          <Input
            type="text"
            value={formData.values.errorcontrolfile}
            onChange={(e) => handleValueChange('errorcontrolfile', e.target.value)}
            disabled={!formData.checkBoxes.errorcontrolfile}
            placeholder={CM.examplePlaceholder('/path/to/error.err')}
            className="font-mono text-13"
          />
        </CaDialogField>

        {/* Ignored table file */}
        <CaDialogField
          label={
            <div className="flex items-center gap-1.5 py-1">
              <Checkbox
                checked={formData.checkBoxes.ignoreclassfile}
                onChange={(e) => handleCheckBoxChange('ignoreclassfile', e.target.checked)}
                label={CM.ignoredTableFile}
              />
            </div>
          }
        >
          <Input
            type="text"
            value={formData.values.ignoreclassfile}
            onChange={(e) => handleValueChange('ignoreclassfile', e.target.value)}
            disabled={!formData.checkBoxes.ignoreclassfile}
            placeholder={CM.examplePlaceholder('/path/to/ignore.txt')}
            className="font-mono text-13"
          />
        </CaDialogField>
      </CaDialogFieldGrid>
    </CaDialogGroup>
  );
}
