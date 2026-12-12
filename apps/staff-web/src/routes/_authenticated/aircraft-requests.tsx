import { createFileRoute } from '@tanstack/react-router'
import { AircraftRequestsPage } from '@staff-web/features/aircraft-management/AircraftRequestsPage'

export const Route = createFileRoute('/_authenticated/aircraft-requests')({
  component: AircraftRequestsPage,
})
