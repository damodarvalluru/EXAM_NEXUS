import { Body, Controller, Get, Headers, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { Public } from '../../common/decorators/public.decorator';
import type { RequestWithContext } from '../../common/middleware/request-context.middleware';
import { AssistantService } from './assistant.service';

export class AssistantAskBodyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  question!: string;
}

@ApiTags('assistant')
@Public()
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get('knowledge')
  @ApiOperation({ summary: 'List role-permitted ExamNexus Help Centre knowledge and AI availability' })
  knowledge(@Headers('authorization') authorization: string | undefined) {
    return this.assistant.getKnowledge(authorization);
  }

  @Post('ask')
  @ApiOperation({ summary: 'Ask the role-aware ExamNexus Assistant grounded in Help Centre docs' })
  ask(
    @Body() dto: AssistantAskBodyDto,
    @Headers('authorization') authorization: string | undefined,
    @Req() request: RequestWithContext,
  ) {
    return this.assistant.ask(dto.question, authorization, request.ip ?? 'unknown');
  }
}
