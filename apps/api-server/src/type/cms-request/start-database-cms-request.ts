import { BaseCmsRequest } from './base-cms-request';

export type StartDatabaseCmsRequest = BaseCmsRequest & {
  /** An ended HA job's group lock line CMS passes over (HaService.withHaJobLock). */
  ignore_ha_job?: string;
  dbname: string;
};
