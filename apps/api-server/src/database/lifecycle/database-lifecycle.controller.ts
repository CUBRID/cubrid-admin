import { Body, Controller, Delete, Get, Logger, Param, Post, Request, HttpCode, HttpStatus } from '@nestjs/common';
import {
  CreateCmsJobResponse,
  DatabaseVolumeInfoClientResponse,
  GetCreatedbInfoClientResponse,
  StartInfoClientResponse,
} from '@api-interfaces';
import {
  SaveDatabaseProfileDto,
  DeleteDatabaseDto,
  CreateDatabaseWithConfigDto,
  StartStopAllDatabasesDto,
  SelectedDatabasesActionDto,
  HaNodeRestartDto,
} from '@type/index';
import { BulkDatabaseActionResult, DatabaseLifecycleService, HaNodeRestartResult, ServiceRestartResult } from './database-lifecycle.service';
import { CmsJobService } from '@cms-job/cms-job.service';
import { assertValidGeneralVolumeSize } from './database-volume-size';
import { LogAction } from '@api-log/log-action.decorator';

/**
 * Controller for handling database lifecycle operations.
 * Handles database start, stop, restart, creation, profile management, and space information.
 *
 * - All endpoints receive `hostUid` as a path parameter
 * - Follows RESTful pattern: /:hostUid/database/{action}/{identifier}
 *
 * @category Controllers
 * @since 1.0.0
 */
@Controller(':hostUid/database')
export class DatabaseLifecycleController {
  private readonly logger = new Logger(DatabaseLifecycleController.name);

  constructor(
    private readonly lifecycleService: DatabaseLifecycleService,
    private readonly cmsJobService: CmsJobService
  ) {}

  /**
   * Get start information for databases on a host.
   * Returns only domain data (BaseCmsResponse fields stripped out).
   *
   * @route GET /:hostUid/database/start-info
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @returns StartInfoClientResponse Start info without CMS envelope fields
   * @example
   * // GET /host-uid/database/start-info
   */
  @Get('start-info')
  async getStartInfo(
    @Request() req,
    @Param('hostUid') hostUid: string
  ): Promise<StartInfoClientResponse> {
    const userId = req.user.sub;

    this.logger.debug(`Getting start info for host: ${hostUid}`);
    const response = await this.lifecycleService.startInfo(userId, hostUid);
    return response;
  }

  /**
   * Get default information for creating a database.
   * Returns default database directory path, CUBRID version, and installation path.
   *
   * @route GET /:hostUid/database/create-info
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @returns GetCreatedbInfoClientResponse Default database creation information
   * @example
   * // GET /host-uid/database/create-info
   */
  @Get('create-info')
  async getCreateInfo(
    @Request() req,
    @Param('hostUid') hostUid: string
  ): Promise<GetCreatedbInfoClientResponse> {
    const userId = req.user.sub;

    this.logger.debug(`Getting create info for host: ${hostUid}`);
    return await this.lifecycleService.getCreatedbInfo(userId, hostUid);
  }

  /**
   * Start a database on a host.
   * Returns latest start info on success, throws domain error (DatabaseError) on failure.
   *
   * @route POST /:hostUid/database/start/:dbname
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @param dbname Database name from path parameter
   * @returns StartInfoClientResponse Latest database start information
   * @example
   * // POST /host-uid/database/start/demodb
   */
  @LogAction('database.start')
  @Post('start/:dbname')
  async startDatabase(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Param('dbname') dbname: string
  ): Promise<StartInfoClientResponse> {
    const userId = req.user.sub;

    this.logger.log(`Starting database: ${dbname} on host: ${hostUid}`);
    const result = await this.lifecycleService.startDatabase(userId, hostUid, dbname);
    return result;
  }

  /**
   * Stop a database on a host.
   * Returns latest start info on success, throws domain error (DatabaseError) on failure.
   *
   * @route POST /:hostUid/database/stop/:dbname
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @param dbname Database name from path parameter
   * @returns StartInfoClientResponse Latest database start information
   * @example
   * // POST /host-uid/database/stop/demodb
   */
  @LogAction('database.stop')
  @Post('stop/:dbname')
  async stopDatabase(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Param('dbname') dbname: string
  ): Promise<StartInfoClientResponse> {
    const userId = req.user.sub;

    this.logger.log(`Stopping database: ${dbname} on host: ${hostUid}`);
    const result = await this.lifecycleService.stopDatabase(userId, hostUid, dbname);
    return result;
  }

  /**
   * Restart a database on a host (stop → start sequence).
   * Returns latest start info on success, throws domain error for each step failure.
   *
   * @route POST /:hostUid/database/restart/:dbname
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @param dbname Database name from path parameter
   * @returns StartInfoClientResponse Latest database start information
   * @example
   * // POST /host-uid/database/restart/demodb
   */
  @LogAction('database.restart')
  @Post('restart/:dbname')
  async restartDatabase(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Param('dbname') dbname: string
  ): Promise<StartInfoClientResponse> {
    const userId = req.user.sub;

    this.logger.log(`Restarting database: ${dbname} on host: ${hostUid}`);
    const result = await this.lifecycleService.restartDatabase(userId, hostUid, dbname);
    return result;
  }

  /**
   * Start, stop or restart exactly the databases in the body (multi-select).
   * Unlike start-all/stop-all, HA databases outside the list are untouched.
   *
   * @route POST /:hostUid/database/bulk
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @param body Action and database names
   * @returns Per-database succeeded/failed/skipped outcome
   * @example
   * // POST /host-uid/database/bulk
   * // Body: { "action": "restart", "dbnames": ["demodb", "testdb"] }
   */
  @LogAction('database.bulk_action')
  @Post('bulk')
  async runSelectedDatabasesAction(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Body() body: SelectedDatabasesActionDto
  ): Promise<BulkDatabaseActionResult> {
    const userId = req.user.sub;

    this.logger.log(`Bulk ${body.action} of databases (${body.dbnames.join(', ')}) on host: ${hostUid}`);
    return await this.lifecycleService.runSelectedDatabasesAction(userId, hostUid, body.action, body.dbnames);
  }

  /**
   * Start every database in the request body on a host, as one whole-service
   * operation rather than N independent per-database calls — HA-configured
   * databases are started one by one with `ha_start <db>`.
   *
   * @route POST /:hostUid/database/start-all
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @param body Database names to start
   * @returns Per-database succeeded/failed/skipped outcome
   * @example
   * // POST /host-uid/database/start-all
   * // Body: { "dbnames": ["demodb", "testdb"] }
   */
  @LogAction('database.start_all')
  @Post('start-all')
  async startAllDatabases(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Body() body: StartStopAllDatabasesDto
  ): Promise<BulkDatabaseActionResult> {
    const userId = req.user.sub;

    this.logger.log(`Starting all databases (${body.dbnames.join(', ')}) on host: ${hostUid}`);
    return await this.lifecycleService.startAllDatabases(userId, hostUid, body.dbnames);
  }

  /**
   * Stop every database in the request body on a host, as one whole-service
   * operation — HA databases are stopped one by one with `ha_stop <db>`.
   *
   * @route POST /:hostUid/database/stop-all
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @param body Database names to stop
   * @returns Per-database succeeded/failed/skipped outcome
   * @example
   * // POST /host-uid/database/stop-all
   * // Body: { "dbnames": ["demodb", "testdb"] }
   */
  @LogAction('database.stop_all')
  @Post('stop-all')
  async stopAllDatabases(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Body() body: StartStopAllDatabasesDto
  ): Promise<BulkDatabaseActionResult> {
    const userId = req.user.sub;

    this.logger.log(`Stopping all databases (${body.dbnames.join(', ')}) on host: ${hostUid}`);
    return await this.lifecycleService.stopAllDatabases(userId, hostUid, body.dbnames);
  }

  /**
   * Start the whole service on a host in one call: brokers, then databases
   * (the auto-start list with `startdb`; on an HA node the HA databases with
   * one node-wide `ha_start`, no dbname), matching `cubrid service start`.
   *
   * @route POST /:hostUid/database/service/start
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @returns Failures across brokers and databases
   * @example
   * // POST /host-uid/database/service/start
   */
  @LogAction('database.start_service')
  @Post('service/start')
  async startWholeService(
    @Request() req,
    @Param('hostUid') hostUid: string
  ): Promise<{ failed: Array<{ name: string; error: string }> }> {
    const userId = req.user.sub;

    this.logger.log(`Starting whole service on host: ${hostUid}`);
    return await this.lifecycleService.startWholeService(userId, hostUid);
  }

  /**
   * Stop the whole service on a host in one call: databases (`stopdb`; on an
   * HA node the HA databases with one node-wide `ha_stop`, no dbname), then
   * brokers, matching `cubrid service stop`.
   *
   * @route POST /:hostUid/database/service/stop
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @returns Failures across databases and brokers
   * @example
   * // POST /host-uid/database/service/stop
   */
  @LogAction('database.stop_service')
  @Post('service/stop')
  async stopWholeService(
    @Request() req,
    @Param('hostUid') hostUid: string
  ): Promise<{ failed: Array<{ name: string; error: string }> }> {
    const userId = req.user.sub;

    this.logger.log(`Stopping whole service on host: ${hostUid}`);
    return await this.lifecycleService.stopWholeService(userId, hostUid);
  }

  /**
   * Restart the whole service on a host in one call: stop, start, then start
   * again the databases that were running before (see
   * DatabaseLifecycleService.restartWholeService).
   *
   * @route POST /:hostUid/database/service/restart
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @returns Stop and start failures, and the databases not started again
   * @example
   * // POST /host-uid/database/service/restart
   */
  @LogAction('database.restart_service')
  @Post('service/restart')
  async restartWholeService(
    @Request() req,
    @Param('hostUid') hostUid: string
  ): Promise<ServiceRestartResult> {
    const userId = req.user.sub;

    this.logger.log(`Restarting whole service on host: ${hostUid}`);
    return await this.lifecycleService.restartWholeService(userId, hostUid);
  }

  /**
   * Restart HA on this one node: node-wide heartbeat stop, wait, start (see
   * DatabaseLifecycleService.restartHaNode). On the Master it is a failover,
   * done only with `agreeMasterFailover`.
   *
   * @route POST /:hostUid/database/ha-node/restart
   * @returns The stop and start steps, the role before and after, or why nothing was done (`refused`)
   */
  @LogAction('database.restart_ha_node')
  @Post('ha-node/restart')
  async restartHaNode(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Body() body: HaNodeRestartDto
  ): Promise<HaNodeRestartResult> {
    this.logger.log(`Restarting HA on node: ${hostUid}`);
    return await this.lifecycleService.restartHaNode(req.user.sub, hostUid, body?.agreeMasterFailover === true);
  }

  /**
   * Create or update a database profile for a host (same route for first save and credential refresh).
   * Returns latest start info on success (isProfileExists is updated).
   *
   * @route POST /:hostUid/database/register/:dbname
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @param dbname Database name from path parameter
   * @param body Request body: `id` required; `password` optional (omitted → `""`)
   * @returns StartInfoClientResponse Latest database start information
   * @example
   * // POST /host-uid/database/register/demodb
   * // Body: { "id": "user" } or { "id": "user", "password": "pass" }
   */
  @LogAction('database.save_login')
  @Post('register/:dbname')
  async saveDatabaseProfile(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Param('dbname') dbname: string,
    @Body() body: SaveDatabaseProfileDto
  ): Promise<StartInfoClientResponse> {
    const userId = req.user.sub;

    return await this.lifecycleService.saveDatabaseProfile(
      userId,
      hostUid,
      dbname,
      body.id,
      body.password ?? ''
    );
  }

  /**
   * Forget a database's stored login profile (saved id/password).
   * Returns latest start info on success (isProfileExists is updated).
   *
   * @route DELETE /:hostUid/database/register/:dbname
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @param dbname Database name from path parameter
   * @returns StartInfoClientResponse Latest database start information
   * @example
   * // DELETE /host-uid/database/register/demodb
   */
  @LogAction('database.delete_login')
  @Delete('register/:dbname')
  async deleteDatabaseProfile(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Param('dbname') dbname: string
  ): Promise<StartInfoClientResponse> {
    const userId = req.user.sub;

    return await this.lifecycleService.deleteDatabaseProfile(userId, hostUid, dbname);
  }

  /**
   * Create a new database with optional configuration.
   * Executes database creation, user update, auto-add volume, and auto-start in sequence.
   * Returns results from all executed operations.
   *
   * @route POST /:hostUid/database/create
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @param body Request body containing database creation and configuration information
   * @returns CreateDatabaseWithConfigResponse Results from all executed operations
   * @example
   * // POST /host-uid/database/create
   * // Body: {
   * //   "dbname": "testdb", "numpage": "1000", "pagesize": "16384", ...,
   * //   "updateUser": { "dbname": "testdb", "username": "user", ... },
   * //   "setAutoAddVol": { "data": "ON", ... },
   * //   "setAutoStart": { "confname": "cubridconf", "dbname": "testdb" }
   * // }
   */
  @LogAction('database.create')
  @Post('create')
  @HttpCode(HttpStatus.ACCEPTED)
  async createDatabase(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Body() body: CreateDatabaseWithConfigDto
  ): Promise<CreateCmsJobResponse> {
    const userId = req.user.sub;

    assertValidGeneralVolumeSize(body.numpage, body.pagesize);
    this.logger.log(`Enqueue create database job: ${body.dbname} on host: ${hostUid}`);
    return await this.cmsJobService.createJob(userId, hostUid, 'create', body.dbname, body);
  }

  /**
   * Get database volume/space information for a database on a host.
   * Returns domain-only data (CMS envelope removed).
   *
   * @route GET /:hostUid/database/volume-info/:dbname
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @param dbname Database name from path parameter
   * @returns DatabaseVolumeInfoClientResponse Database volume/space information
   * @example
   * // GET /host-uid/database/volume-info/demodb
   */
  @Get('volume-info/:dbname')
  async getDatabaseVolumeInfo(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Param('dbname') dbname: string
  ): Promise<DatabaseVolumeInfoClientResponse> {
    const userId = req.user.sub;

    this.logger.debug(
      `Getting volume info for database: ${dbname} on host: ${hostUid}`
    );
    const response = await this.lifecycleService.getDBSpaceInfo(userId, hostUid, dbname);
    return response;
  }

  /**
   * Delete a database. Starts a CMS job (deletedb) and returns its id; the
   * job then forgets the database's stored login and removes it from
   * cubrid.conf.
   *
   * @route DELETE /:hostUid/database/:dbname
   * @param req Express request (contains authenticated user)
   * @param hostUid Host unique identifier from path parameter
   * @param dbname Database name from path parameter
   * @param body Request body containing delbackup option
   * @returns CreateCmsJobResponse The job id (HTTP 202)
   * @example
   * // DELETE /host-uid/database/testdb
   * // Body: { "delbackup": "y" }
   */
  @LogAction('database.delete')
  @Delete(':dbname')
  @HttpCode(HttpStatus.ACCEPTED)
  async deleteDatabase(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Param('dbname') dbname: string,
    @Body() body: DeleteDatabaseDto
  ): Promise<CreateCmsJobResponse> {
    const userId = req.user.sub;

    this.logger.log(`Enqueue delete job: ${dbname} on host: ${hostUid}`);
    return await this.cmsJobService.createJob(userId, hostUid, 'delete', dbname, body);
  }
}
