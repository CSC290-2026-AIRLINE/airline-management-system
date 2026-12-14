import { createFileRoute } from '@tanstack/react-router'
import { useBookingPnrApi } from '../../../features/booking-pnr/api/client'
import { clearFlowDraft, saveItinerary } from '../../../features/booking-pnr/flow/draft'
import { milesItinerary } from '../../../features/booking-pnr/flow/miles'
import type { Cabin } from '../../../features/booking-search/api/types'
import { parseAwardSearch } from '../../../features/loyalty/award-search'
import { FlightSearchPage, type BookWithMiles } from '../../../features/loyalty/components/FlightSearchPage'
import { LoyaltyError } from '../../../features/loyalty/components/LoyaltyPages'

export const Route = createFileRoute('/_authenticated/loyalty/flights')({
  validateSearch: parseAwardSearch,
  component: FlightSearchRoute,
  errorComponent: LoyaltyError,
})

function FlightSearchRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const { getAwardTaxes } = useBookingPnrApi()

  const book: BookWithMiles = async (choices, party) => {
    const taxes = await getAwardTaxes()
    const legs = choices.map(({ flight, date, cabin, miles }) => ({ ...flight, date, cabin: cabin as Cabin, miles }))
    clearFlowDraft()
    saveItinerary(milesItinerary(legs, party, taxes))
    await navigate({ to: '/booking' })
  }

  return <FlightSearchPage search={search} onSearch={(next) => void navigate({ search: next })} onBook={book} />
}
