import { useLayoutEffect, useState } from 'react'

/** Chart height in pixels. */
export const CHART_HEIGHT = 236

/** The plot area inside a chart of `width` pixels: room on the left for the y labels, below for the x labels. */
export function plotArea(width: number) {
  const left = 40
  const right = width - 12
  const top = 22
  const bottom = 196
  return { left, right, top, bottom, width: right - left, height: bottom - top }
}

export type PlotArea = ReturnType<typeof plotArea>

export const GRID_INTERVALS = 4

/** The top gridline: the smallest 1, 2 or 5 times a power of ten step that fits the busiest day in four intervals. */
export function axisTop(maxSessions: number): number {
  const raw = Math.max(maxSessions, GRID_INTERVALS) / GRID_INTERVALS
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= raw) ?? raw
  return step * GRID_INTERVALS
}

/** The days labelled under the axis: about one per 52px, evenly spaced, and the last one unless it would crowd the one before. */
export function labelledIndexes(count: number, plotWidth: number): number[] {
  const step = Math.max(1, Math.ceil(count / Math.max(1, Math.floor(plotWidth / 52))))
  const indexes: number[] = []
  for (let index = 0; index < count; index += step) {
    indexes.push(index)
  }
  if (count > 0 && count - 1 - indexes[indexes.length - 1] >= step / 2 + 1) {
    indexes.push(count - 1)
  }
  return indexes
}

/**
 * The width of the element the chart sits in, kept up to date as the window or the card resizes. The chart draws at
 * this width (never below `min`), so its text stays the same size at every screen width.
 */
export function useChartWidth(min: number) {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(480)
  useLayoutEffect(() => {
    if (!element) return
    const measure = () => setWidth(Math.max(min, Math.floor(element.clientWidth)))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, min])
  return { ref: setElement, width }
}
