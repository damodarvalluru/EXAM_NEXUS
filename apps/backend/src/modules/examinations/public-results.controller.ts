import { Body, Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { ResultLinksService } from './result-links.service';

export class PublicResultLookupDto {
  @IsString()
  @MinLength(1)
  @MaxLength(320)
  identifier!: string;

  @IsOptional()
  @IsString()
  @MaxLength(36)
  organisationId?: string;
}

/**
 * Public student result-access portal endpoints. Every lookup strictly verifies
 * both the active non-expired 27-day ResultLink and the organisation-configured
 * student identifier before exposing only authorised result fields.
 */
@ApiTags('public-results')
@Public()
@Controller('public/results/links')
export class PublicResultsController {
  constructor(private readonly resultLinks: ResultLinksService) {}

  @Get(':token')
  @ApiOperation({ summary: 'Get active result link metadata and required identification parameter' })
  getLinkInfo(@Param('token') token: string, @Req() request: RequestWithContext) {
    return this.resultLinks.getPublicLinkInfo(token, request.ip ?? 'unknown');
  }

  @Post(':token/lookup')
  @ApiOperation({ summary: 'Validate student identifier and retrieve individual published result' })
  lookup(@Param('token') token: string, @Body() dto: PublicResultLookupDto, @Req() request: RequestWithContext) {
    return this.resultLinks.lookupPublicResult(token, dto.identifier, dto.organisationId, request.ip ?? 'unknown');
  }

  @Post(':token/download')
  @ApiOperation({ summary: 'Download individual published result scorecard as Excel (.xlsx)' })
  async download(
    @Param('token') token: string,
    @Body() dto: PublicResultLookupDto,
    @Req() request: RequestWithContext,
    @Res() response: Response,
  ): Promise<void> {
    const { buffer, fileName } = await this.resultLinks.buildSingleResultExcel(
      token,
      dto.identifier,
      dto.organisationId,
      request.ip ?? 'unknown',
    );
    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    response.setHeader('Cache-Control', 'no-store');
    response.send(buffer);
  }

  @Post(':token/download-pdf')
  @ApiOperation({ summary: 'Download individual published result scorecard as PDF' })
  async downloadPdf(
    @Param('token') token: string,
    @Body() dto: PublicResultLookupDto,
    @Req() request: RequestWithContext,
    @Res() response: Response,
  ): Promise<void> {
    const { buffer, fileName } = await this.resultLinks.buildSingleResultPdf(
      token,
      dto.identifier,
      dto.organisationId,
      request.ip ?? 'unknown',
    );
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    response.setHeader('Cache-Control', 'no-store');
    response.send(buffer);
  }
}
