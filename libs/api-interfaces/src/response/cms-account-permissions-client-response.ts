/**
 * The CMS account a host is connected with, and what CMS user management
 * gives it (getdbmtuserinfo). `admin` is the CMS admin account, which may do
 * everything. `dbnames` are the databases in its DB authority list.
 */
export type CmsAccountPermissionsClientResponse = {
  username: string;
  admin: boolean;
  casauth: string;
  dbcreate: string;
  statusmonitorauth: string;
  dbnames: string[];
};
