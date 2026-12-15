import { Body, Controller, Get, Post, Query, ValidationPipe } from '@nestjs/common'
import { Public } from '@backend/auth/decorators/public.decorator'
import { BookingError } from '../booking-pnr/common/booking-error'
import { DestinationsQueryDto } from './dto/destinations.dto'
import { SearchFlightsDto } from './dto/search-flights.dto'
import { SearchService } from './search.service'

@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Public()
  @Get('airports')
  airports() {
    return this.search.airports()
  }

  @Public()
  @Get('destinations')
  destinations(
    @Query(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
        exceptionFactory: () => new BookingError('INVALID_BOOKING_STATE', 'Invalid departure airport', 400),
      }),
    )
    query: DestinationsQueryDto,
  ) {
    return this.search.destinations(query.origin)
  }

  @Public()
  @Post('flights')
  flights(
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
        exceptionFactory: () => new BookingError('INVALID_BOOKING_STATE', 'Invalid flight search criteria', 400),
      }),
    )
    request: SearchFlightsDto,
  ) {
    return this.search.search(request)
  }
}
