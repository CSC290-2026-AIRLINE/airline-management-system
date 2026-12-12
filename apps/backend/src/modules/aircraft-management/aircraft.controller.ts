import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseFilters,
  UseGuards,
  UsePipes,
} from '@nestjs/common'
import { CurrentUser } from '@backend/auth/decorators/current-user.decorator'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'
import { AircraftService } from './aircraft.service'
import { ApiExceptionFilter } from './api-exception.filter'
import { ApiValidationPipe } from './api-validation.pipe'
import { CurrentStaffService } from './current-staff.service'
import {
  AircraftListQueryDto,
  AvailabilityQueryDto,
  CreateAircraftDto,
  CreateAircraftMaintenanceDto,
  CreateAircraftStatusDto,
  DecideAircraftMaintenanceDto,
  SetOperatingDaysDto,
  StatusChangesQueryDto,
  UpdateAircraftDto,
  UpdateAircraftMaintenanceDto,
} from './dto/aircraft.dto'
import { StaffGuard } from './staff.guard'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'

/**
 * Every route needs a staff account, except the seat map and the capacity: Features 3b, 6, 10 and 17 read those
 * during booking, check-in and baggage handling, where the caller may hold a customer token.
 */
@Controller('aircraft')
@UseFilters(ApiExceptionFilter)
@UsePipes(ApiValidationPipe)
export class AircraftController {
  constructor(
    private readonly aircraftService: AircraftService,
    private readonly currentStaff: CurrentStaffService,
  ) {}

  @UseGuards(StaffGuard)
  @Get()
  findAll(@Query() query: AircraftListQueryDto) {
    return this.aircraftService.findAll(query)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Post()
  async create(@Body() dto: CreateAircraftDto, @CurrentUser() user: AuthenticatedUser) {
    const staffId = await this.currentStaff.resolveStaffId(user.id)
    return this.aircraftService.create(dto, staffId)
  }

  @UseGuards(StaffGuard)
  @Get('available')
  getAvailable(@Query() query: AvailabilityQueryDto) {
    return this.aircraftService.getAvailableAircraft(query)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Get('status-changes')
  getStatusChanges(@Query() query: StatusChangesQueryDto) {
    return this.aircraftService.getStatusChanges(query)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.aircraftService.findOne(id)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Put(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAircraftDto, @CurrentUser() user: AuthenticatedUser) {
    const staffId = await this.currentStaff.resolveStaffId(user.id)
    return this.aircraftService.update(id, dto, staffId)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Get(':id/status')
  getStatus(@Param('id', ParseUUIDPipe) id: string) {
    return this.aircraftService.getStatus(id)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Post(':id/status')
  async createStatus(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateAircraftStatusDto, @CurrentUser() user: AuthenticatedUser) {
    const staffId = await this.currentStaff.resolveStaffId(user.id)
    return this.aircraftService.createStatus(id, dto, staffId)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @HttpCode(204)
  @Delete(':id/status/:periodId')
  async removeStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('periodId', ParseUUIDPipe) periodId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const staffId = await this.currentStaff.resolveStaffId(user.id)
    return this.aircraftService.removeStatus(id, periodId, staffId)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Get(':id/status/history')
  getStatusHistory(@Param('id', ParseUUIDPipe) id: string) {
    return this.aircraftService.getStatusHistory(id)
  }

  @Get(':id/seat-map')
  getSeatMap(@Param('id', ParseUUIDPipe) id: string) {
    return this.aircraftService.getSeatMap(id)
  }

  @Get(':id/capacity')
  getCapacity(@Param('id', ParseUUIDPipe) id: string) {
    return this.aircraftService.getCapacity(id)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Get(':id/availability')
  getAvailability(@Param('id', ParseUUIDPipe) id: string, @Query() query: AvailabilityQueryDto) {
    return this.aircraftService.getAvailability(id, query)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Get(':id/maintenance')
  getMaintenanceList(@Param('id', ParseUUIDPipe) id: string) {
    return this.aircraftService.getMaintenanceList(id)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Post(':id/maintenance')
  async createMaintenance(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateAircraftMaintenanceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const staffId = await this.currentStaff.resolveStaffId(user.id)
    return this.aircraftService.createMaintenance(id, dto, staffId)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Post(':id/maintenance/:maintenanceId/decision')
  @HttpCode(200)
  async decideMaintenance(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('maintenanceId', ParseUUIDPipe) maintenanceId: string,
    @Body() dto: DecideAircraftMaintenanceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const staffId = await this.currentStaff.resolveStaffId(user.id)
    return this.aircraftService.decideMaintenance(id, maintenanceId, dto.decision, staffId)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Put(':id/maintenance/:maintenanceId')
  async updateMaintenance(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('maintenanceId', ParseUUIDPipe) maintenanceId: string,
    @Body() dto: UpdateAircraftMaintenanceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const staffId = await this.currentStaff.resolveStaffId(user.id)
    return this.aircraftService.updateMaintenance(id, maintenanceId, dto, staffId)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Get(':id/operating-days')
  getOperatingDays(@Param('id', ParseUUIDPipe) id: string) {
    return this.aircraftService.getOperatingDays(id)
  }

  @UseGuards(StaffGuard)
  @RequireScreen('f09.fleet_aircraft')
  @Put(':id/operating-days')
  async setOperatingDays(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetOperatingDaysDto, @CurrentUser() user: AuthenticatedUser) {
    const staffId = await this.currentStaff.resolveStaffId(user.id)
    return this.aircraftService.setOperatingDays(id, dto, staffId)
  }
}
