import { Controller, Get, Param, Query, UseFilters, UseGuards, ValidationPipe } from '@nestjs/common'
import { Public } from '@backend/auth/decorators/public.decorator'
import { FlightsQueryDto } from './dto/flights-query.dto'
import { IntegrationErrorFilter } from './integration-error.filter'
import { ApiKeyGuard } from './guards/api-key.guard'
import { RateLimitGuard } from './guards/rate-limit.guard'
import { IntegrationsService } from './integrations.service'

/**
 * Read-only lookups for the IoT group's robot. `@Public()` only steps past the global `JwtAuthGuard`; these routes are
 * guarded by the `X-API-Key` header and then the rate limit instead, and nothing else in the app uses that key.
 */
@Public()
@UseFilters(IntegrationErrorFilter)
@UseGuards(ApiKeyGuard, RateLimitGuard)
@Controller('integrations')
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get('flights')
  flights(@Query(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })) query: FlightsQueryDto) {
    return this.integrations.flights(query)
  }

  @Get('boarding-passes/:reference')
  boardingPass(@Param('reference') reference: string) {
    return this.integrations.boardingPass(reference)
  }
}
