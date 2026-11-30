const BANGKOK_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' })

/** The Bangkok calendar day (UTC+7, no DST) of an instant, as YYYY-MM-DD. Business dates follow the airline's home day, not UTC. */
export function bangkokDate(instant: Date): string {
  return BANGKOK_DATE.format(instant)
}
