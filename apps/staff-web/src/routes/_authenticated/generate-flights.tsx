import { createFileRoute } from '@tanstack/react-router'
import { AuthGate } from '@staff-web/features/flight-scheduling/components/AuthGate'
import { GenerateFlightsPage } from '@staff-web/features/flight-scheduling/pages/GenerateFlightsPage'

export const Route = createFileRoute('/_authenticated/generate-flights')({
  // ?pattern=<id> pre-ticks that pattern, as the Patterns page's "Generate flights" button does.
  // ?request=<id> puts the flight of an accepted aircraft request back into the preview.
  validateSearch: (search: Record<string, unknown>): { pattern?: string; request?: string } => ({
    ...(typeof search.pattern === 'string' && { pattern: search.pattern }),
    ...(typeof search.request === 'string' && { request: search.request }),
  }),
  component: GenerateFlightsRoute,
})

function GenerateFlightsRoute() {
  const { pattern, request } = Route.useSearch()
  return (
    <AuthGate>
      <GenerateFlightsPage pattern={pattern} request={request} />
    </AuthGate>
  )
}
