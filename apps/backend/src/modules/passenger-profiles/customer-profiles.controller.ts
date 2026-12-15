import { FullPassportAccess, StaffProfilesGuard } from './staff-profiles.guard'
import { F7ExceptionFilter, F7ValidationPipe } from '@backend/modules/passenger-profiles/f7-exception.filter'
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseFilters, UseGuards, UsePipes } from '@nestjs/common'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import { CurrentUser } from '@backend/auth/decorators/current-user.decorator'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'
import { CustomerAccountProfilesService } from './customer-account-profiles.service'
import { CreateSavedPassengerDto } from './dto/passenger-profiles.dto'
import { SearchCustomersDto } from './dto/search-customers.dto'
import { PassengerProfilesService } from './passenger-profiles.service'

/** `passenger.id` is a `@db.Uuid`, so a bad one is a client error rather than a Postgres cast failure. */
const CUSTOMER_ID_PIPE = new ParseUUIDPipe({ errorHttpStatusCode: 400 })

/**
 * Same pipe as `PassengerProfilesController`, and for the same reason: `main.ts` registers no
 * global pipe, so a controller without its own `@UsePipes` is silently unvalidated.
 */
const CUSTOMER_VALIDATION_PIPE = new F7ValidationPipe({ transform: true, whitelist: true })

/**
 * The account-holder side of the Feature 7 Artifact's route table, which lists `/staff/customers`
 * alongside `/staff/passengers`.
 *
 * These are real routes with their own query DTO rather than a client-side filter over the
 * passenger list. The filter happened to produce the same rows, but it also meant the contract
 * existed only in the browser: the Artifact's route was absent from the API, and a caller had no
 * documented way to ask for account holders that could not also return travellers.
 *
 * `:id` is the **passenger id** of the holder — the same id `GET /api/staff/passengers` and
 * `GET /api/staff/passengers/:id` use. An account holder is a passenger row that also owns a
 * `customer`, and reusing that id is what lets the staff-web client key a person by one id
 * regardless of which route loaded the row. A traveller id is a `404` here.
 *
 * Response shapes are unchanged from the passenger routes, and passport visibility uses the same
 * `toSummary`, so the client maps both identically.
 *
 * The global JWT guard authenticates the caller. StaffProfilesGuard then requires
 * an active staff account; customer tokens are rejected.
 */
@UsePipes(CUSTOMER_VALIDATION_PIPE)
@UseFilters(F7ExceptionFilter)
@RequireScreen('f07.customer_search', 'f03.book_for_customer')
@UseGuards(StaffProfilesGuard)
@Controller('staff/customers')
export class CustomerProfilesController {
  constructor(
    private readonly passengerProfiles: PassengerProfilesService,
    private readonly customerProfiles: CustomerAccountProfilesService,
  ) {}

  @Get()
  searchAccountHolders(@Query() query: SearchCustomersDto, @FullPassportAccess() fullPassport: boolean) {
    return this.passengerProfiles.searchAccountHolders(query, fullPassport)
  }

  @Get(':id')
  getAccountHolder(
    @Param('id', CUSTOMER_ID_PIPE) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @FullPassportAccess() fullPassport: boolean,
  ) {
    return this.passengerProfiles.getAccountHolder(id, actor, fullPassport)
  }

  /** Book for customer saves a traveller typed by staff directly to the chosen customer's account. */
  @RequireScreen('f03.book_for_customer')
  @Post(':id/passengers')
  @HttpCode(201)
  createSavedPassenger(
    @Param('id', CUSTOMER_ID_PIPE) id: string,
    @Body() body: CreateSavedPassengerDto,
    @CurrentUser() actor: AuthenticatedUser,
    @FullPassportAccess() fullPassport: boolean,
  ) {
    return this.customerProfiles.createPassengerForStaff(id, body, actor.id, fullPassport)
  }
}
