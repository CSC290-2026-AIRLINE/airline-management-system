/** Sky colours, top to horizon. */
const SKIES = [
  ['#14213d', '#f4a261'],
  ['#1d3557', '#e76f51'],
  ['#264653', '#e9c46a'],
  ['#2b2d6e', '#f28482'],
  ['#0b3954', '#ffbf69'],
]

/** A small seeded generator, so one airport code always draws the same picture. */
function randomFrom(code: string): () => number {
  let state = [...code].reduce((hash, letter) => Math.imul(hash ^ letter.charCodeAt(0), 16777619) >>> 0, 2166136261)
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

/** A ridge line across the card, closed along the bottom. */
function ridge(random: () => number, base: number, height: number): string {
  const points = Array.from({ length: 9 }, (_, index) => `L${index * 37.5},${Math.round(base - random() * height)}`)
  return `M0,200 ${points.join(' ')} L300,200 Z`
}

/** Artwork for a destination that has no photo: a sunset sky, hills and the airport code. Decorative only. */
export function DestinationArt({ code, className }: { code: string; className?: string }) {
  const random = randomFrom(code)
  const [top, horizon] = SKIES[Math.floor(random() * SKIES.length)]
  // Kept top right: above the code and clear of the country badge.
  const sun = { cx: Math.round(200 + random() * 55), cy: Math.round(36 + random() * 14), r: Math.round(18 + random() * 10) }
  const farHills = ridge(random, 165, 60)
  const nearHills = ridge(random, 190, 45)
  const gradient = `destination-sky-${code}`

  return (
    <svg viewBox="0 0 300 200" preserveAspectRatio="xMidYMid slice" aria-hidden className={className}>
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={top} />
          <stop offset="0.85" stopColor={horizon} />
        </linearGradient>
      </defs>
      <rect width="300" height="200" fill={`url(#${gradient})`} />
      <circle {...sun} fill="#fff3d6" opacity="0.9" />
      <path d={farHills} fill={top} opacity="0.55" />
      <path d={nearHills} fill="#101a30" />
      <text x="150" y="125" textAnchor="middle" fill="#ffffff" fontSize="56" fontWeight="700" letterSpacing="6">
        {code}
      </text>
    </svg>
  )
}
