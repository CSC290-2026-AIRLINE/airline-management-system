import { useEffect, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'

/**
 * Whether the browser is printing, or the page is being captured for the PDF download (`exportPdf` fires the same events). Print must have every row of a list, not the page the screen
 * shows, so lists read this and open up while it is true. `beforeprint` is flushed so the rows are in the page before
 * it is laid out for the printer.
 */
let printing = false
const listeners = new Set<() => void>()

function setPrinting(next: boolean) {
  printing = next
  listeners.forEach((listener) => listener())
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeprint', () => flushSync(() => setPrinting(true)))
  window.addEventListener('afterprint', () => setPrinting(false))
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function usePrinting(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => printing,
    () => false,
  )
}

/** Runs `callback` once printing is over, to put back what was loaded only for the printout. */
export function useAfterPrint(callback: () => void) {
  useEffect(() => {
    window.addEventListener('afterprint', callback)
    return () => window.removeEventListener('afterprint', callback)
  }, [callback])
}

/**
 * A list that reads its rows from the server a page at a time registers a loader here while it is on screen. The loader
 * fetches every row and puts them in the page.
 */
type PrintLoader = () => Promise<void>
const loaders = new Set<PrintLoader>()

export function registerPrintLoader(loader: PrintLoader): () => void {
  loaders.add(loader)
  return () => {
    loaders.delete(loader)
  }
}

/** Every server-paged list loads all of its rows. A list that cannot load them keeps the rows it has, with a note saying so. */
export async function loadAllRows(): Promise<void> {
  await Promise.allSettled([...loaders].map((load) => load()))
}
