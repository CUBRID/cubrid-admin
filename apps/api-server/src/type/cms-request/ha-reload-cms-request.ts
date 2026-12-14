import { BaseCmsRequest } from './base-cms-request';

/**
 * CMS `ha_reload` request body (`token` is merged in by `BaseService.executeCmsRequest`).
 */
export type HaReloadCmsRequest = BaseCmsRequest & {
  /** An ended HA job's group lock line CMS passes over (HaService.withHaJobLock). */
  ignore_ha_job?: string;
  task: 'ha_reload';
};
