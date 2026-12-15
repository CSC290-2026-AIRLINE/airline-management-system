/** Payment statuses that cannot be retried with the same idempotency key. */
export function paymentAttemptIsDead(status: string): boolean {
  return ['failed', 'voided', 'expired', 'cancelled', 'reversed'].includes(status.trim().toLowerCase())
}

/** What the receipt tells staff when checkout settles without a hosted page and does not capture. */
export function paymentResultMessage(status: string): string {
  switch (status.trim().toLowerCase()) {
    case 'failed':
      return 'The payment failed. The customer was not charged.'
    case 'voided':
    case 'cancelled':
      return 'The payment was cancelled before capture. The customer was not charged.'
    case 'expired':
      return 'The payment expired. The customer was not charged.'
    case 'authorised':
      return 'The payment is authorised and still processing. Check the booking status before trying again.'
    case 'processing':
      return 'The payment is still processing. Check the booking status before trying again.'
    case 'created':
      return 'The payment is still pending. Check the booking status before trying again.'
    case 'reversed':
      return 'The payment was reversed and refunded.'
    default:
      return `The payment ended with status “${status || 'unknown'}”. Check the booking status before trying again.`
  }
}
