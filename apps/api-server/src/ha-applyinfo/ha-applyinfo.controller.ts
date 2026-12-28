import { Body, Controller, Param, Post, Request } from '@nestjs/common';
import { HaApplyInfoAllDto } from './ha-applyinfo.dto';
import { HaApplyInfoService } from './ha-applyinfo.service';

/** POC (HA applyinfo): HA copy and apply state of this host's HA databases. */
@Controller(':hostUid/ha/applyinfo')
export class HaApplyInfoController {
  constructor(private readonly service: HaApplyInfoService) {}

  /** @route POST /:hostUid/ha/applyinfo/all */
  @Post('all')
  async all(@Request() req, @Param('hostUid') hostUid: string, @Body() body: HaApplyInfoAllDto) {
    return this.service.applyInfoAll(req.user.sub, hostUid, body);
  }
}
