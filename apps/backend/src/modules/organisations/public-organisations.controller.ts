import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { OrganisationsService } from './organisations.service';

/**
 * Public, read-only organisation lookup used by the student examination and
 * result portals. Only admin-approved organisations are exposed.
 */
@ApiTags('public-organisations')
@Public()
@Controller('public/organisations')
export class PublicOrganisationsController {
  constructor(private readonly organisations: OrganisationsService) {}

  @Get('approved')
  @ApiOperation({ summary: 'List admin-approved organisations for the public portal dropdown' })
  listApproved() {
    return this.organisations.listApprovedOrganisations();
  }
}
