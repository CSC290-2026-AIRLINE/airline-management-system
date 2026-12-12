import { formatDayMonth } from './format'
import type { DailySessionPoint } from './types'

const BASELINE = 200
const PLOT_HEIGHT = 192
const PLOT_LEFT = 52
const PLOT_WIDTH = 922
const MAX_BAR_WIDTH = 40
const MIN_BAR_WIDTH = 2
const GRID_INTERVALS = 4

/** The top gridline: the smallest 1, 2 or 5 times a power of ten step that fits the busiest day in four intervals. */
function axisTop(maxSessions: number): number {
  const raw = Math.max(maxSessions, GRID_INTERVALS) / GRID_INTERVALS
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= raw) ?? raw
  return step * GRID_INTERVALS
}

/** Every day gets an equal slot across the plot, with the bar centred in it. A 30-day window gives the design's 18px bars. */
function barLayout(index: number, count: number): { left: number; width: number } {
  const slot = PLOT_WIDTH / count
  const width = Math.min(MAX_BAR_WIDTH, Math.max(MIN_BAR_WIDTH, Math.round(slot * 0.58)))
  return { left: PLOT_LEFT + index * slot + (slot - width) / 2, width }
}

/** The days labelled under the axis: about seven, evenly spaced, and always the last one (unless it would crowd the one before). */
function labelledIndexes(count: number): number[] {
  if (count <= 8) {
    return Array.from({ length: count }, (_, index) => index)
  }
  const step = Math.ceil(count / 7)
  const indexes: number[] = []
  for (let index = 0; index < count; index += step) {
    indexes.push(index)
  }
  if (count - 1 - indexes[indexes.length - 1] >= step / 2) {
    indexes.push(count - 1)
  }
  return indexes
}

interface SessionsChartProps {
  /** One point per day in the window, oldest first. */
  points: DailySessionPoint[]
  /** Text shown at the right of the card header, e.g. "Last 30 days". */
  summary: string
}

/**
 * "Sessions per day" bar chart (Figma node 4:209), drawn with absolute positioning. The scale follows the busiest day
 * and the bars follow the number of days, so a quiet week and a busy year both fill the plot.
 */
export function SessionsChart({ points, summary }: SessionsChartProps) {
  const labelled = labelledIndexes(points.length)
  const top = axisTop(Math.max(0, ...points.map((point) => point.sessions)))
  const unit = PLOT_HEIGHT / top
  const gridlines = Array.from({ length: GRID_INTERVALS + 1 }, (_, index) => (top / GRID_INTERVALS) * index)
  const lastLabel = points.length > 0 ? formatDayMonth(points[points.length - 1].date) : ''

  return (
    <section className="ra-card">
      <header className="ra-cardHeader">
        <h2 className="ra-cardTitle">Sessions per day</h2>
        <p className="ra-cardSummary">{summary}</p>
      </header>

      <div className="ra-chart" role="img" aria-label={`Sessions per day, ${points.length} days`}>
        {gridlines.map((value) => (
          <div key={value} className={`ra-gridline${value === 0 ? ' ra-gridline--baseline' : ''}`} style={{ top: BASELINE - value * unit }}>
            <span className="ra-yLabel">{value}</span>
          </div>
        ))}

        {points.map((point, index) => {
          const height = point.sessions > 0 ? Math.max(1, Math.round(point.sessions * unit)) : 0
          const { left, width } = barLayout(index, points.length)
          const isToday = index === points.length - 1
          return (
            <div
              key={point.date}
              className={`ra-bar${isToday ? ' ra-bar--today' : ''}`}
              style={{ left, width, top: BASELINE - height, height }}
              title={`${formatDayMonth(point.date)}: ${point.sessions} sessions`}
            />
          )
        })}

        {labelled.map((index) => (
          <p
            key={points[index].date}
            className="ra-xLabel"
            style={{ left: barLayout(index, points.length).left + barLayout(index, points.length).width / 2 }}
          >
            {formatDayMonth(points[index].date)}
          </p>
        ))}
      </div>

      <div className="ra-legend">
        <span className="ra-legendItem">
          <span className="ra-legendSwatch ra-legendSwatch--daily" aria-hidden="true" />
          Daily sessions
        </span>
        <span className="ra-legendItem">
          <span className="ra-legendSwatch ra-legendSwatch--today" aria-hidden="true" />
          Today · {lastLabel}
        </span>
      </div>
    </section>
  )
}
