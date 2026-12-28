import { Module } from '@nestjs/common';
import { HostModule } from '@host';
import { CmsHttpsClientModule } from '@cms-https-client/cms-https-client.module';
import { DatabaseUserModule } from '@database/user/database-user.module';
import { HaApplyInfoController } from './ha-applyinfo.controller';
import { HaApplyInfoService } from './ha-applyinfo.service';

/** POC (HA applyinfo): kept apart from HaModule so the two HA POCs merge without touching the same files. */
@Module({
  imports: [HostModule, CmsHttpsClientModule, DatabaseUserModule],
  controllers: [HaApplyInfoController],
  providers: [HaApplyInfoService],
})
export class HaApplyInfoModule {}
