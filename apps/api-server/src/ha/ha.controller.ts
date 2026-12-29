import { Body, Controller, Logger, Param, Post, Request } from '@nestjs/common';
import { HeartbeatListClientResponse } from '@api-interfaces';
import { HaReloadCmsResponse } from '@type/cms-response';
import { HaAddNodesDto, HaAddNodesJobDto, HaAddNodesRollbackDto, HaCheckNodeDto, HaCheckOptionsDto, HaCheckServerDto, HeartbeatListDto } from '@type/index';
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
   * POC (HA node add): starts the check of this host.
   *
   * @route POST /:hostUid/ha/add-nodes/check-server
   */
  @SkipActionLog()
  @Post('add-nodes/check-server')
  async checkServer(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaCheckServerDto) {
    this.logger.log(`HA node add: check of host ${hostUid}`);
    return await this.haService.checkServer(req.user.sub, hostUid, body);
  }

  /**
   * POC (HA node add): the login to a new or an existing node from this host, then its check.
   *
   * @route POST /:hostUid/ha/add-nodes/check-node
   */
  @SkipActionLog()
  @Post('add-nodes/check-node')
  async checkNode(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaCheckNodeDto) {
    this.logger.log(`HA node add: node check from host ${hostUid}`);
    return await this.haService.checkNode(req.user.sub, hostUid, body);
  }

  /**
   * POC (HA node add): starts the check of the options.
   *
   * @route POST /:hostUid/ha/add-nodes/check-options
   */
  @SkipActionLog()
  @Post('add-nodes/check-options')
  async checkOptions(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaCheckOptionsDto) {
    this.logger.log(`HA node add: options check on host ${hostUid}`);
    return await this.haService.checkOptions(req.user.sub, hostUid, body);
  }

  /**
   * POC: starts a plan (checks only) or a run of adding nodes.
   *
   * @route POST /:hostUid/ha/add-nodes/start
   */
  @LogAction('ha.add_nodes')
  @Post('add-nodes/start')
  async addNodes(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesDto) {
    this.logger.log(`HA node add: ${body.action} on host ${hostUid}`);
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
   * POC: the HA jobs running on this host's CMS.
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
   * POC: cancels the running job.
   *
   * @route POST /:hostUid/ha/add-nodes/cancel
   */
  @LogAction('ha.cancel_add_nodes')
  @Post('add-nodes/cancel')
  async cancelAddNodes(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaAddNodesJobDto) {
    this.logger.log(`HA node add: cancel on host ${hostUid}`);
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
    this.logger.log(`HA node add: rollback on host ${hostUid}`);
    return await this.haService.rollbackAddNodes(req.user.sub, hostUid, body);
  }
}
