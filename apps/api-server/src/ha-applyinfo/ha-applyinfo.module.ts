import { Module } from '@nestjs/common';
import { HostModule } from '@host';
import { CmsHttpsClientModule } from '@cms-https-client/cms-https-client.module';
import { DatabaseUserModule } from '@database/user/database-user.module';
import { HaApplyInfoController } from './ha-applyinfo.controller';
import { HaApplyInfoService } from './ha-applyinfo.service';

/** HA copy and apply state (gethaapplyinfo), kept apart from HaModule. */
@Module({
  imports: [HostModule, CmsHttpsClientModule, DatabaseUserModule],
  controllers: [HaApplyInfoController],
  providers: [HaApplyInfoService],
})
export class HaApplyInfoModule {}
