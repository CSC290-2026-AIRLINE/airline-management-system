import { useEffect, useState } from 'react'
import type { BookingDetail } from '../api/types'
import { Card, CardContent, CardHeader, CardTitle } from '@customer-web/components/ui/card'
import { useReceiptsApi } from '@customer-web/features/payments-checkout/api/receipts'
import type { ReceiptSummaryDto } from '@customer-web/features/payments-checkout/types'
import { formatMoney } from '../lib/format'

/**
 * What was paid for the booking. Once it is paid, the receipt (Feature 5a) says how the total was split between a voucher
 * and the card. Until then, or if the receipt cannot be read, the card shows the fares alone.
 */
export function PaymentCard({ booking }: { booking: BookingDetail }) {
  const miles = booking.paymentType === 'miles'
  const [receipt, setReceipt] = useState<ReceiptSummaryDto | null>(null)
  const receipts = useReceiptsApi()

  useEffect(() => {
    // A held or expired booking has not been paid, so it has no receipt to look for.
    if (miles || booking.status === 'held' || booking.status === 'expired') return
    let cancelled = false
    receipts
      .listReceipts({ search: booking.reference })
      .then((list) => {
        // The newest flight receipt of this booking. Seat changes, meals and the like are other payments with the same reference.
        const paid = list.items.find((item) => item.source_feature === 3 && item.booking_reference === booking.reference)
        if (!cancelled) setReceipt(paid ?? null)
      })
      .catch(() => {
        if (!cancelled) setReceipt(null)
      })
    return () => {
      cancelled = true
    }
    // `receipts` is rebuilt every render, so it stays out of the dependency list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking.reference, booking.status, miles])

  const voucher = receipt?.voucher_amount ?? 0

  return (
    <Card>
      <CardHeader>
        <CardTitle>Payment</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <dl className="text-sm">
          <div className="flex justify-between gap-4 py-1.5">
            <dt className="text-muted-foreground">Fares</dt>
            <dd className="tabular-nums">{formatMoney(booking.total, booking.currency)}</dd>
          </div>
          {voucher > 0 ? (
            <div className="flex justify-between gap-4 py-1.5">
              <dt className="text-muted-foreground">Voucher</dt>
              <dd className="tabular-nums">−{formatMoney(voucher, booking.currency)}</dd>
            </div>
          ) : null}
          <div className="flex justify-between gap-4 py-1.5">
            <dt className="text-muted-foreground">Paid with</dt>
            <dd className="">{miles ? 'Flython Miles' : (receipt?.paid_with ?? 'Card payment')}</dd>
          </div>
          <div className="mt-2 flex justify-between gap-4 border-t pt-3 text-base font-semibold">
            <dt>{receipt && voucher > 0 ? 'Paid by card' : 'Total'}</dt>
            <dd className="tabular-nums">{formatMoney(receipt && voucher > 0 ? receipt.card_amount : booking.total, booking.currency)}</dd>
          </div>
        </dl>
        <p className="text-xs text-muted-foreground">
          {miles
            ? 'Cancelling shows any fee and miles returned before you confirm.'
            : 'Cancelling shows the fee and refund before you confirm. Any refund goes back to your original card.'}
        </p>
      </CardContent>
    </Card>
  )
}
