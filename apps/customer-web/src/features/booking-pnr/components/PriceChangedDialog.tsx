import type { PriceChangedDialogProps } from './contracts'
import { Button } from '@customer-web/components/ui/button'
import { Dialog } from './Dialog'
import { formatMoney } from '../lib/format'

const formatMiles = (miles: number) => `${miles.toLocaleString('en-US')} miles`

export function PriceChangedDialog({
  open,
  previousTotal,
  newTotal,
  currency,
  previousMiles,
  newMiles,
  onContinue,
  onCancel,
}: PriceChangedDialogProps) {
  const milesChanged = newMiles !== undefined && newMiles !== previousMiles
  const cashChanged = Math.round(previousTotal * 100) !== Math.round(newTotal * 100)
  const rows = [
    ...(milesChanged ? [{ label: 'Miles', before: formatMiles(previousMiles ?? 0), after: formatMiles(newMiles) }] : []),
    ...(cashChanged || !milesChanged
      ? [
          {
            label: milesChanged ? 'Taxes by card' : 'Total',
            before: formatMoney(previousTotal, currency),
            after: formatMoney(newTotal, currency),
          },
        ]
      : []),
  ]
  const price = [
    ...(milesChanged ? [formatMiles(newMiles)] : []),
    ...(cashChanged || !milesChanged ? [formatMoney(newTotal, currency)] : []),
  ]
  return (
    <Dialog
      open={open}
      title={milesChanged ? 'The miles price has changed' : 'The price has changed'}
      description={
        milesChanged
          ? 'The award price was updated since you searched. No miles were spent and nothing is held yet.'
          : 'Fares were updated since you searched. Nothing is held yet.'
      }
      onClose={onCancel}
      footer={
        <>
          <Button variant="outline" type="button" onClick={onCancel}>
            Back to search
          </Button>
          <Button type="button" onClick={onContinue}>
            Continue at {price.join(' + ')}
          </Button>
        </>
      }
    >
      <dl className="divide-y rounded-lg border bg-muted/40 text-sm">
        {rows.map((row) => (
          <div key={row.label} className="space-y-1 px-4 py-2.5">
            <dt className="font-medium">{row.label}</dt>
            <dd className="flex items-center justify-between gap-4 tabular-nums">
              <span className="text-muted-foreground line-through decoration-muted-foreground/60">{row.before}</span>
              <span className="text-base font-semibold">{row.after}</span>
            </dd>
          </div>
        ))}
      </dl>
    </Dialog>
  )
}
