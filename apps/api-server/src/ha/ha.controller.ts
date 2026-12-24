import { Body, Controller, Logger, Param, Post, Request } from '@nestjs/common';
import { HeartbeatListClientResponse } from '@api-interfaces';
import { HaReloadCmsResponse } from '@type/cms-response';
import { HaAddNodesCleanupDto, HaAddNodesDto, HaRestartDto, HaRestartRollbackDto, HaAddNodesJobDto, HaAddNodesRollbackDto, HaSshCheckDto, HeartbeatListDto } from '@type/index';
import { HaService } from './ha.service';
import { LogAction, SkipActionLog } from '@api-log/log-action.decorator';

@Controller(':hostUid/ha')
export class HaController {
  private readonly logger = new Logger(HaController.name);

  constructor(private readonly haService: HaService) {}

  /**
   * Get HA heartbeat information.
   * CMS task: heartbeatlist
   *
   * @route POST /:hostUid/ha/heartbeat-list
   */
  @SkipActionLog()
  @Post('heartbeat-list')
  async heartbeatList(
    @Request() req,
    @Param('hostUid') hostUid: string,
    @Body() body: HeartbeatListDto
  ): Promise<HeartbeatListClientResponse> {
    const userId = req.user.sub;
    this.logger.debug(`Getting HA heartbeat list on host: ${hostUid}`);
    return await this.haService.heartbeatList(userId, hostUid, body);
  }

  /**
   * Reload HA configuration on the CMS host.
   * CMS task: ha_reload
   *
   * @route POST /:hostUid/ha/reload
   */
  @LogAction('ha.reload')
  @Post('reload')
  async haReload(
    @Request() req,
    @Param('hostUid') hostUid: string
  ): Promise<HaReloadCmsResponse> {
    const userId = req.user.sub;
    this.logger.log(`HA reload on host: ${hostUid}`);
    return await this.haService.haReload(userId, hostUid);
  }

  /**
   * POC (HA node add): ssh connection check from this host to a new or an existing node.
   *
   * @route POST /:hostUid/ha/add-nodes/check-connection
   */
  @SkipActionLog()
  @Post('add-nodes/check-connection')
  async checkSshConnection(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaSshCheckDto) {
    this.logger.log(`HA node add POC: ssh check from host ${hostUid}`);
    return await this.haService.checkSshConnection(req.user.sub, hostUid, body);
  }

  /**
   * POC: starts a plan (checks only) or a run of adding nodes.
   *
   * @route POST /:hostUid/ha/add-nodes/start
   */
  @LogAction('ha.add_nodes')
  @Post('add-nodes/start')
  async addNodes(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesDto) {
    this.logger.log(`HA node add POC: ${body.action} on host ${hostUid}`);
    return await this.haService.addNodes(req.user.sub, hostUid, body);
  }

  /**
   * POC: the runs started on this host, to find one again after the browser closed.
   *
   * @route POST /:hostUid/ha/add-nodes/jobs
   */
  @SkipActionLog()
  @Post('add-nodes/jobs')
  async addNodesJobs(@Request() req, @Param('hostUid') hostUid: string) {
    return await this.haService.addNodesJobs(req.user.sub, hostUid);
  }

  /**
   * POC: the jobs of this host's CMS that hold the HA lock (either kind), and its HA group lock.
   *
   * @route POST /:hostUid/ha/add-nodes/held
   */
  @SkipActionLog()
  @Post('add-nodes/held')
  async heldJobs(@Request() req, @Param('hostUid') hostUid: string) {
    return await this.haService.heldJobs(req.user.sub, hostUid);
  }

  /**
   * POC: a job's state, steps, plan and new log.
   *
   * @route POST /:hostUid/ha/add-nodes/status
   */
  @SkipActionLog()
  @Post('add-nodes/status')
  async addNodesStatus(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    return await this.haService.addNodesStatus(req.user.sub, hostUid, body);
  }

  /**
   * POC: lets go of the HA lock of a stopped job whose undo cannot finish, after HA was brought back by hand
   * (nothing of the job is undone).
   *
   * @route POST /:hostUid/ha/add-nodes/force-unlock
   */
  @LogAction('ha.force_unlock')
  @Post('add-nodes/force-unlock')
  async forceUnlockAddNodes(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    this.logger.log(`HA node add POC: force unlock on host ${hostUid}`);
    return await this.haService.forceUnlock(req.user.sub, hostUid, body, 'add-nodes');
  }

  /**
   * POC: removes a job's HA group lock line from this node (another node of the job), after the job was let go by
   * force on its host.
   *
   * @route POST /:hostUid/ha/add-nodes/force-unlock-line
   */
  @LogAction('ha.force_unlock_line')
  @Post('add-nodes/force-unlock-line')
  async forceUnlockLineAddNodes(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    this.logger.log(`HA node add POC: force unlock line on host ${hostUid}`);
    return await this.haService.forceUnlockLine(req.user.sub, hostUid, body, 'add-nodes');
  }

  /**
   * POC: cancels the running job.
   *
   * @route POST /:hostUid/ha/add-nodes/cancel
   */
  @LogAction('ha.cancel_add_nodes')
  @Post('add-nodes/cancel')
  async cancelAddNodes(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    this.logger.log(`HA node add POC: cancel on host ${hostUid}`);
    return await this.haService.cancelAddNodes(req.user.sub, hostUid, body);
  }

  /**
   * POC: undoes what an interrupted job changed.
   *
   * @route POST /:hostUid/ha/add-nodes/rollback
   */
  @LogAction('ha.rollback_add_nodes')
  @Post('add-nodes/rollback')
  async rollbackAddNodes(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesRollbackDto) {
    this.logger.log(`HA node add POC: rollback on host ${hostUid}`);
    return await this.haService.rollbackAddNodes(req.user.sub, hostUid, body);
  }

  /**
   * POC: deletes the old database folders a successful job moved aside on the new nodes.
   *
   * @route POST /:hostUid/ha/add-nodes/cleanup
   */
  @LogAction('ha.cleanup_add_nodes')
  @Post('add-nodes/cleanup')
  async cleanupAddNodes(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesCleanupDto) {
    this.logger.log(`HA node add POC: cleanup on host ${hostUid}`);
    return await this.haService.cleanupAddNodes(req.user.sub, hostUid, body);
  }

  /**
   * POC (HA restart): plan or run the full restart of the HA group.
   *
   * @route POST /:hostUid/ha/restart/start
   */
  @LogAction('ha.restart')
  @Post('restart/start')
  async restartGroup(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaRestartDto) {
    this.logger.log(`HA restart POC: ${body.action} on host ${hostUid}`);
    return await this.haService.restartGroup(req.user.sub, hostUid, body);
  }

  /**
   * POC: the HA restart runs started on this host.
   *
   * @route POST /:hostUid/ha/restart/jobs
   */
  @SkipActionLog()
  @Post('restart/jobs')
  async restartJobs(@Request() req, @Param('hostUid') hostUid: string) {
    return await this.haService.restartJobs(req.user.sub, hostUid);
  }

  /**
   * POC: a restart job's state, steps, checks and log.
   *
   * @route POST /:hostUid/ha/restart/status
   */
  @SkipActionLog()
  @Post('restart/status')
  async restartStatus(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    return await this.haService.restartStatus(req.user.sub, hostUid, body);
  }

  /**
   * POC: lets go of the HA lock of a stopped restart job whose undo cannot finish, after HA was brought back by hand.
   *
   * @route POST /:hostUid/ha/restart/force-unlock
   */
  @LogAction('ha.force_unlock')
  @Post('restart/force-unlock')
  async forceUnlockRestart(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    this.logger.log(`HA restart POC: force unlock on host ${hostUid}`);
    return await this.haService.forceUnlock(req.user.sub, hostUid, body, 'restart');
  }

  /**
   * POC: removes a restart job's HA group lock line from this node (another node of the job), after the job was let
   * go by force on its host.
   *
   * @route POST /:hostUid/ha/restart/force-unlock-line
   */
  @LogAction('ha.force_unlock_line')
  @Post('restart/force-unlock-line')
  async forceUnlockLineRestart(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    this.logger.log(`HA restart POC: force unlock line on host ${hostUid}`);
    return await this.haService.forceUnlockLine(req.user.sub, hostUid, body, 'restart');
  }

  /**
   * POC: cancels the running restart job.
   *
   * @route POST /:hostUid/ha/restart/cancel
   */
  @LogAction('ha.cancel_restart')
  @Post('restart/cancel')
  async cancelRestart(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    this.logger.log(`HA restart POC: cancel on host ${hostUid}`);
    return await this.haService.cancelRestart(req.user.sub, hostUid, body);
  }

  /**
   * POC: starts again the nodes a stopped restart job stopped.
   *
   * @route POST /:hostUid/ha/restart/rollback
   */
  @LogAction('ha.rollback_restart')
  @Post('restart/rollback')
  async rollbackRestart(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaRestartRollbackDto) {
    this.logger.log(`HA restart POC: rollback on host ${hostUid}`);
    return await this.haService.rollbackRestart(req.user.sub, hostUid, body);
  }
}
