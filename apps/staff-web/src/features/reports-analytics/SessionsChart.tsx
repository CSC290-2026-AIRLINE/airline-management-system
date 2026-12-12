import { Card } from '@staff-web/components/ui/card'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@staff-web/components/ui/tooltip'
import { GRID_INTERVALS, CHART_HEIGHT, axisTop, labelledIndexes, plotArea, useChartWidth } from './chart'
import { formatCount, formatDayMonth, formatDayMonthYear } from './format'
import { CARD, CARD_NOTE, CARD_TITLE } from './lib-styles'
import type { DailySessionPoint } from './types'

const MAX_BAR_WIDTH = 40

interface SessionsChartProps {
  /** One point per day in the window, oldest first. */
  points: DailySessionPoint[]
  /** Text shown at the right of the card header, e.g. "Last 30 days". */
  summary: string
}

/**
 * "Sessions per day" bar chart (Figma node 4:209), drawn as SVG at the width of its card. The scale follows the busiest
 * day and the bars follow the number of days, so a quiet week and a busy year both fill the plot. Every day has a hover
 * and keyboard target, as tall as the plot, so a day with no sessions can still be read.
 */
export function SessionsChart({ points, summary }: SessionsChartProps) {
  const { ref, width } = useChartWidth(260)
  const plot = plotArea(width)
  const top = axisTop(Math.max(0, ...points.map((point) => point.sessions)))
  const y = (value: number) => plot.bottom - (value / top) * plot.height
  const ticks = Array.from({ length: GRID_INTERVALS + 1 }, (_, index) => (top / GRID_INTERVALS) * index)
  const slot = plot.width / Math.max(1, points.length)
  const barWidth = Math.min(MAX_BAR_WIDTH, Math.max(1, slot * 0.7))
  const lastLabel = points.length > 0 ? formatDayMonth(points[points.length - 1].date) : ''

  return (
    <Card className={CARD}>
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <h2 className={CARD_TITLE}>Sessions per day</h2>
        <span className={CARD_NOTE}>{summary}</span>
      </div>

      <TooltipProvider delayDuration={80}>
        <div ref={ref} className="w-full min-w-0 overflow-x-auto">
          <svg
            viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
            style={{ width, height: CHART_HEIGHT }}
            className="block max-w-none overflow-visible font-sans"
            role="group"
            aria-label={`Sessions per day, ${points.length} days`}
          >
            <g className="fill-muted-foreground text-[11px]">
              <text x={0} y={10} className="font-medium">
                Sessions
              </text>
              {ticks.map((tick, index) => (
                <g key={tick}>
                  <line
                    x1={plot.left}
                    x2={plot.right}
                    y1={y(tick)}
                    y2={y(tick)}
                    className={index === 0 ? 'stroke-muted-foreground/50' : 'stroke-line'}
                  />
                  <text x={plot.left - 8} y={y(tick) + 4} textAnchor="end">
                    {formatCount(tick)}
                  </text>
                </g>
              ))}
              {labelledIndexes(points.length, plot.width).map((index) => (
                <text key={points[index].date} x={plot.left + (index + 0.5) * slot} y={215} textAnchor="middle">
                  {formatDayMonth(points[index].date)}
                </text>
              ))}
            </g>

            {points.map((point, index) => {
              const isToday = index === points.length - 1
              const height = point.sessions > 0 ? Math.max(1, plot.bottom - y(point.sessions)) : 0
              const summaryLine = `${formatCount(point.sessions)} ${point.sessions === 1 ? 'session' : 'sessions'}`
              return (
                <g key={point.date}>
                  <rect
                    x={plot.left + (index + 0.5) * slot - barWidth / 2}
                    y={plot.bottom - height}
                    width={barWidth}
                    height={height}
                    rx={Math.min(3, barWidth / 2)}
                    className={isToday ? 'fill-gold' : 'fill-primary'}
                    aria-hidden="true"
                  />
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <rect
                        x={plot.left + index * slot}
                        y={plot.top}
                        width={slot}
                        height={plot.height}
                        fill="transparent"
                        tabIndex={0}
                        role="img"
                        aria-label={`${formatDayMonthYear(point.date)}: ${summaryLine}`}
                        className="cursor-default outline-none hover:fill-primary/5 focus-visible:fill-ring/10 focus-visible:stroke-ring"
                      />
                    </TooltipTrigger>
                    <TooltipContent side="top" sideOffset={8} className="flex flex-col gap-1 px-3 py-2.5 text-xs leading-normal">
                      <strong>{formatDayMonthYear(point.date)}</strong>
                      <span className="font-normal opacity-85">{summaryLine}</span>
                      {isToday && <span className="font-normal opacity-85">Today</span>}
                    </TooltipContent>
                  </Tooltip>
                </g>
              )
            })}
          </svg>
        </div>
      </TooltipProvider>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 shrink-0 rounded-xs bg-primary" />
          Daily sessions
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 shrink-0 rounded-xs bg-gold" />
          Today · {lastLabel}
        </span>
      </div>
    </Card>
  )
}
