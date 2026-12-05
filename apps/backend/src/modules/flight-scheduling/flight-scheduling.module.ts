import { Module } from '@nestjs/common'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { AirportFeeController } from './airport-fee.controller'
import { AirportFeeService } from './airport-fee.service'
import { AirportController } from './airport.controller'
import { AirportService } from './airport.service'
import { CongestionController } from './congestion.controller'
import { CongestionService } from './congestion.service'
import { FlightSchedulingController } from './flight-scheduling.controller'
import { FlightSchedulingService } from './flight-scheduling.service'
import { RouteController } from './route.controller'
import { RouteService } from './route.service'
import { ScheduleBuilderController } from './schedule-builder.controller'
import { ScheduleBuilderService } from './schedule-builder.service'
import { SettingsController } from './settings.controller'
import { SettingsService } from './settings.service'
import { TimetableController } from './timetable.controller'
import { TimetableService } from './timetable.service'
import { AIRCRAFT_DIRECTORY, DbAircraftDirectory } from './operations/aircraft-directory'
import { AircraftController } from './operations/aircraft.controller'
import { AircraftRequestController } from './operations/aircraft-request.controller'
import { AircraftRequestService } from './operations/aircraft-request.service'
import { AIRCRAFT_REQUESTS, MissingAircraftRequestStore } from './operations/aircraft-requests'
import { AircraftFeasibilityService } from './operations/aircraft-feasibility.service'
import { ApprovalController } from './operations/approval.controller'
import { ApprovalService } from './operations/approval.service'
import { ApprovalPolicyController } from './operations/approval-policy.controller'
import { ApprovalPolicyService } from './operations/approval-policy.service'
import { AUDIT_SINK, AuditServiceSink } from './operations/audit-sink'
import { CascadeDetector } from './operations/cascade-detector'
import { ConflictService } from './operations/conflict.service'
import { FLIGHT_CLOCK, InterimMachineClock } from './operations/flight-clock'
import { FlightConfirmService } from './operations/flight-confirm.service'
import { FlightEventBus, FlightEventPublisher } from './operations/flight-event-bus'
import { FlightEventWriter } from './operations/flight-event-writer'
import { FlightOperationsController } from './operations/flight-operations.controller'
import { FlightOperationsService } from './operations/flight-operations.service'
import { FlightInsightService } from './operations/flight-insight.service'
import { GateCheckService } from './operations/gate-check.service'
import { DbScheduleApprovals, SCHEDULE_APPROVALS } from './operations/schedule-approvals'
import { StaffActorService } from './operations/staff-actor.service'

@Module({
  imports: [AuditModule],
  controllers: [
    FlightSchedulingController,
    AirportController,
    RouteController,
    TimetableController,
    ScheduleBuilderController,
    SettingsController,
    AirportFeeController,
    CongestionController,
    FlightOperationsController,
    ApprovalPolicyController,
    ApprovalController,
    AircraftController,
    AircraftRequestController,
  ],
  providers: [
    FlightSchedulingService,
    AirportService,
    RouteService,
    TimetableService,
    ScheduleBuilderService,
    SettingsService,
    AirportFeeService,
    CongestionService,
    ApprovalPolicyService,
    ApprovalService,
    AircraftFeasibilityService,
    // Until Feature 9 publishes its aircraft API, availability and type facts are read from its tables.
    { provide: AIRCRAFT_DIRECTORY, useClass: DbAircraftDirectory },
    // Until Feature 1 publishes its simulation clock, business times come from the machine clock.
    { provide: FLIGHT_CLOCK, useClass: InterimMachineClock },
    { provide: AUDIT_SINK, useClass: AuditServiceSink },
    { provide: SCHEDULE_APPROVALS, useClass: DbScheduleApprovals },
    // The aircraft_request table does not exist yet, so the endpoints answer 502.
    { provide: AIRCRAFT_REQUESTS, useClass: MissingAircraftRequestStore },
    AircraftRequestService,
    FlightEventWriter,
    FlightEventBus,
    FlightEventPublisher,
    FlightConfirmService,
    GateCheckService,
    FlightInsightService,
    CascadeDetector,
    StaffActorService,
    FlightOperationsService,
    ConflictService,
  ],
  exports: [
    FlightSchedulingService,
    AirportService,
    RouteService,
    TimetableService,
    ScheduleBuilderService,
    AircraftFeasibilityService,
    FlightEventWriter,
    FlightEventBus,
    FLIGHT_CLOCK,
  ],
})
export class FlightSchedulingModule {}
