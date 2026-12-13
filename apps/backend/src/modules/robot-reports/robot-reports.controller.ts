import { Controller, Get, Param, Query, UseGuards, ValidationPipe } from '@nestjs/common'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import { OverviewQueryDto, QaLogsQueryDto, SessionsQueryDto } from './dto/reports-query.dto'
import { RobotReportsService } from './robot-reports.service'
import { ROBOT_REPORTS_SCREEN } from './robot-reports.screens'
import { RobotStaffGuard } from './robot-staff.guard'

const query = () => new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })

/**
 * `/api/reports/*`: how passengers use the airport robot. The global JWT guard signs the user in; `RobotStaffGuard` needs
 * an active staff account and `@RequireScreen` a role that holds `f16.reports` in Role access (a refusal is audited).
 * Every route is a read.
 */
@Controller('reports')
@RequireScreen(ROBOT_REPORTS_SCREEN)
@UseGuards(RobotStaffGuard)
export class RobotReportsController {
  constructor(private readonly reports: RobotReportsService) {}

  @Get('overview')
  overview(@Query(query()) dto: OverviewQueryDto) {
    return this.reports.overview(dto)
  }

  @Get('sessions')
  sessions(@Query(query()) dto: SessionsQueryDto) {
    return this.reports.sessions(dto)
  }

  @Get('sessions/:id')
  transcript(@Param('id') id: string) {
    return this.reports.transcript(id)
  }

  @Get('qa-logs')
  qaLogs(@Query(query()) dto: QaLogsQueryDto) {
    return this.reports.qaLogs(dto)
  }
}
