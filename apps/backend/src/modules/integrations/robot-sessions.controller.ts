import { Body, Controller, HttpCode, Param, Post, UseFilters, UseGuards, ValidationPipe } from '@nestjs/common'
import { Public } from '@backend/auth/decorators/public.decorator'
import { AddQuestionDto } from './dto/robot-session.dto'
import { IntegrationErrorFilter } from './integration-error.filter'
import { ApiKeyGuard } from './guards/api-key.guard'
import { RateLimitGuard } from './guards/rate-limit.guard'
import { RobotSessionsService } from './robot-sessions.service'

/**
 * Where the robot saves a conversation (Feature 16): start a session, add each question with its answer, end it. Same
 * protection as the lookups: the rate limit, then the `X-API-Key` header, and `@Public()` only steps past the JWT guard.
 */
@Public()
@UseFilters(IntegrationErrorFilter)
@UseGuards(RateLimitGuard, ApiKeyGuard)
@Controller('integrations/sessions')
export class RobotSessionsController {
  constructor(private readonly sessions: RobotSessionsService) {}

  @Post()
  start() {
    return this.sessions.start()
  }

  @Post(':id/questions')
  addQuestion(
    @Param('id') id: string,
    @Body(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) dto: AddQuestionDto,
  ) {
    return this.sessions.addQuestion(id, dto)
  }

  @Post(':id/end')
  @HttpCode(200)
  end(@Param('id') id: string) {
    return this.sessions.end(id)
  }
}
