import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common'
import { CurrentUser } from '@backend/auth/decorators/current-user.decorator'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import { CustomerServiceService } from './customer-service.service'
import { CreateComplaintDto } from './dto/create-complaint.dto'
import { UpdateNotificationPreferencesDto } from './dto/preferences.dto'
import {
  AddCaseNoteDto,
  AssignCaseOwnerDto,
  ChartsQueryDto,
  DecideCompensationDto,
  DeliveryLogQueryDto,
  LinkStaffDto,
  StaffComplaintListQueryDto,
  UpdateCaseStatusDto,
  UpdateNotificationTemplateDto,
} from './dto/staff-actions.dto'
import { CustomerServiceStaffGuard } from './guards/customer-service-staff.guard'
import { SupervisorOnly } from './decorators/supervisor-only.decorator'

// Scoped to this module, like pricing's pipe: other teams' endpoints keep their own rules.
const validation = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })

/** The signed-in customer's own complaints. Complaints are account-only; there is no guest flow. */
@Controller('complaints')
@UsePipes(validation)
export class CustomerComplaintsController {
  constructor(private readonly service: CustomerServiceService) {}

  @Post()
  create(@Body() dto: CreateComplaintDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(user.id, user.email, dto)
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.service.listForCustomer(user.id)
  }

  @Get(':caseNumber')
  findOne(@Param('caseNumber') caseNumber: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.getForCustomer(user.id, caseNumber)
  }

  @Post(':caseNumber/reopen')
  @HttpCode(200)
  reopen(@Param('caseNumber') caseNumber: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.reopenForCustomer(user.id, caseNumber)
  }
}

/** The staff complaints inbox. Protected by CustomerServiceStaffGuard. */
@Controller('staff/complaints')
@RequireScreen('f13.service_compensation')
@UseGuards(CustomerServiceStaffGuard)
@UsePipes(validation)
export class StaffComplaintsController {
  constructor(private readonly service: CustomerServiceService) {}

  @Get('me')
  getMe(@CurrentUser() user: AuthenticatedUser) {
    return this.service.getCurrentStaff(user.id)
  }

  @Get('staff-members')
  getStaffMembers() {
    return this.service.getStaffMembers()
  }

  /** Every staff member, for linking the person an employee complaint names. */
  @Get('linkable-staff')
  getLinkableStaff() {
    return this.service.getLinkableStaff()
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: StaffComplaintListQueryDto) {
    return this.service.listForStaff(user.id, query)
  }

  /** Cases per status over every case, for the inbox counters (the list itself is capped). */
  @Get('counts')
  getCounts(@CurrentUser() user: AuthenticatedUser) {
    return this.service.countsForStaff(user.id)
  }

  @Get('charts')
  getCharts(@CurrentUser() user: AuthenticatedUser, @Query() query: ChartsQueryDto) {
    return this.service.getChartsForStaff(user.id, query.month)
  }

  @Get('delivery-log')
  getDeliveryLog(@CurrentUser() user: AuthenticatedUser, @Query() query: DeliveryLogQueryDto) {
    return this.service.getDeliveryLogForStaff(user.id, query)
  }

  // Every CS staff member may read templates; only the supervisor edits them.
  @Get('templates')
  getTemplates(@CurrentUser() user: AuthenticatedUser) {
    return this.service.getTemplatesForStaff(user.id)
  }

  @SupervisorOnly()
  @Patch('templates/:code')
  updateTemplate(@Param('code') code: string, @Body() dto: UpdateNotificationTemplateDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.updateTemplateForStaff(user.id, code, dto)
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.getForStaff(user.id, id)
  }

  @SupervisorOnly()
  @Patch(':id/assign')
  assignOwner(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignCaseOwnerDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.assignOwner(user.id, id, dto.staffId)
  }

  @Patch(':id/status')
  setStatus(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCaseStatusDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.setStatus(user.id, id, dto.status, dto.resolutionNote, dto.duplicateOfCaseId)
  }

  @Patch(':id/linked-staff')
  linkStaff(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LinkStaffDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.linkStaff(user.id, id, dto.staffId)
  }

  @Post(':id/notes')
  @HttpCode(201)
  addNote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AddCaseNoteDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.addNote(user.id, id, dto.note)
  }

  @SupervisorOnly()
  @Post(':id/compensation')
  @HttpCode(201)
  decideCompensation(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideCompensationDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.decideCompensation(user.id, id, dto)
  }

  /** Sends a compensation decision left pending back to Feature 5b. 409 when it is already paid or failed. */
  @SupervisorOnly()
  @Post(':id/compensation/retry')
  @HttpCode(200)
  retryCompensation(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.retryCompensation(user.id, id)
  }

  @Post('delivery-log/:id/retry')
  @HttpCode(200)
  retryNotification(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.retryNotificationForStaff(user.id, id)
  }
}

/** Customer notification preferences controller: GET and PUT /customers/me/notification-preferences */
@Controller('customers/me/notification-preferences')
@UsePipes(validation)
export class CustomerNotificationPreferencesController {
  constructor(private readonly service: CustomerServiceService) {}

  @Get()
  getPreferences(@CurrentUser() user: AuthenticatedUser) {
    return this.service.getPreferencesForCustomer(user.id)
  }

  @Put()
  updatePreferences(@Body() dto: UpdateNotificationPreferencesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.updatePreferencesForCustomer(user.id, dto)
  }
}
