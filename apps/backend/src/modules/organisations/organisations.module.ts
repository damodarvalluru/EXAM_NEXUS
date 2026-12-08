import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { AuthModule } from '../auth/auth.module';
import { OrganisationsController } from './organisations.controller';
import { OrganisationsService } from './organisations.service';
import { PublicOrganisationsController } from './public-organisations.controller';

@Module({
  imports: [CommonModule, AuthModule],
  controllers: [OrganisationsController, PublicOrganisationsController],
  providers: [OrganisationsService],
  exports: [OrganisationsService],
})
export class OrganisationsModule {}
