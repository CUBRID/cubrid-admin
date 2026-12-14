import { Body, Controller, Logger, Param, Post, Request } from '@nestjs/common';
import { HeartbeatListClientResponse } from '@api-interfaces';
import { HaReloadCmsResponse } from '@type/cms-response';
import { HaAddNodesCleanupDto, HaAddNodesDto, HaApplyConfigDto, HaApplyConfigRollbackDto, HaAddNodesJobDto, HaAddNodesRollbackDto, HaSshCheckDto, HeartbeatListDto } from '@type/index';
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
   * POC (HA settings apply): plan or run the apply of the saved HA settings.
   *
   * @route POST /:hostUid/ha/apply-config/start
   */
  @LogAction('ha.apply_config')
  @Post('apply-config/start')
  async applyConfig(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaApplyConfigDto) {
    this.logger.log(`HA settings apply POC: ${body.action} on host ${hostUid}`);
    return await this.haService.applyConfig(req.user.sub, hostUid, body);
  }

  /**
   * POC: the HA settings apply runs started on this host.
   *
   * @route POST /:hostUid/ha/apply-config/jobs
   */
  @SkipActionLog()
  @Post('apply-config/jobs')
  async applyConfigJobs(@Request() req, @Param('hostUid') hostUid: string) {
    return await this.haService.applyConfigJobs(req.user.sub, hostUid);
  }

  /**
   * POC: an apply job's state, steps, plan and log.
   *
   * @route POST /:hostUid/ha/apply-config/status
   */
  @SkipActionLog()
  @Post('apply-config/status')
  async applyConfigStatus(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    return await this.haService.applyConfigStatus(req.user.sub, hostUid, body);
  }

  /**
   * POC: lets go of the HA lock of a stopped apply job whose undo cannot finish, after HA was brought back by hand
   * (nothing of the job is undone).
   *
   * @route POST /:hostUid/ha/apply-config/force-unlock
   */
  @LogAction('ha.force_unlock')
  @Post('apply-config/force-unlock')
  async forceUnlockApplyConfig(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    this.logger.log(`HA settings apply POC: force unlock on host ${hostUid}`);
    return await this.haService.forceUnlock(req.user.sub, hostUid, body, 'apply-config');
  }

  /**
   * POC: removes a settings apply job's HA group lock line from this node (another node of the job), after the job
   * was let go by force on its host.
   *
   * @route POST /:hostUid/ha/apply-config/force-unlock-line
   */
  @LogAction('ha.force_unlock_line')
  @Post('apply-config/force-unlock-line')
  async forceUnlockLineApplyConfig(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    this.logger.log(`HA settings apply POC: force unlock line on host ${hostUid}`);
    return await this.haService.forceUnlockLine(req.user.sub, hostUid, body, 'apply-config');
  }

  /**
   * POC: cancels the running apply job.
   *
   * @route POST /:hostUid/ha/apply-config/cancel
   */
  @LogAction('ha.cancel_apply_config')
  @Post('apply-config/cancel')
  async cancelApplyConfig(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    this.logger.log(`HA settings apply POC: cancel on host ${hostUid}`);
    return await this.haService.cancelApplyConfig(req.user.sub, hostUid, body);
  }

  /**
   * POC: undoes what a stopped apply job changed.
   *
   * @route POST /:hostUid/ha/apply-config/rollback
   */
  @LogAction('ha.rollback_apply_config')
  @Post('apply-config/rollback')
  async rollbackApplyConfig(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaApplyConfigRollbackDto) {
    this.logger.log(`HA settings apply POC: rollback on host ${hostUid}`);
    return await this.haService.rollbackApplyConfig(req.user.sub, hostUid, body);
  }
}
