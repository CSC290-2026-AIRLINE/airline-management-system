import { loadAllRows } from './hooks/usePrinting'

const MARGIN_PT = 24

/**
 * Downloads the open BI page as a PDF file. Every list opens up to all of its rows first (the same as printing), the page
 * is captured as an image and cut into A4 pages. The libraries load on first use so the page itself stays small.
 */
export async function exportPdf(): Promise<void> {
  const report = document.querySelector<HTMLElement>('[data-bi-report]')
  if (!report) return
  await loadAllRows()
  // The same signals the browser sends when printing: lists open up, and `print:` styles apply under `.pdf-capture`.
  window.dispatchEvent(new Event('beforeprint'))
  document.documentElement.classList.add('pdf-capture')
  try {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas-pro'), import('jspdf')])
    const canvas = await html2canvas(report, { scale: 2, backgroundColor: '#ffffff', useCORS: true })
    const pdf = new jsPDF({ unit: 'pt', format: 'a4' })
    const imageWidth = pdf.internal.pageSize.getWidth() - MARGIN_PT * 2
    const pointsPerPixel = imageWidth / canvas.width
    const sliceHeight = Math.floor((pdf.internal.pageSize.getHeight() - MARGIN_PT * 2) / pointsPerPixel)
    // Cut just above a card, table row or list row, so none is sliced through. A last page of only a few pixels is folded into the previous one.
    const scale = canvas.width / report.getBoundingClientRect().width
    const origin = report.getBoundingClientRect().top
    const starts = [...report.querySelectorAll('[data-slot=card], tbody tr, ol > li')].map((card) =>
      Math.round((card.getBoundingClientRect().top - origin) * scale),
    )
    let top = 0
    for (let page = 0; top < canvas.height; page += 1) {
      const limit = top + sliceHeight
      const spill = (MARGIN_PT * 0.9) / pointsPerPixel
      const fits = starts.filter((y) => y > top + sliceHeight * 0.4 && y <= limit)
      const cut = limit + spill >= canvas.height ? canvas.height : fits.length > 0 ? Math.max(...fits) : limit
      const slice = document.createElement('canvas')
      slice.width = canvas.width
      slice.height = cut - top
      slice.getContext('2d')?.drawImage(canvas, 0, top, canvas.width, slice.height, 0, 0, canvas.width, slice.height)
      if (page > 0) pdf.addPage()
      pdf.addImage(slice.toDataURL('image/jpeg', 0.92), 'JPEG', MARGIN_PT, MARGIN_PT, imageWidth, slice.height * pointsPerPixel)
      top = cut
    }
    pdf.save(`bi-${window.location.pathname.split('/').filter(Boolean).pop() ?? 'report'}.pdf`)
  } finally {
    document.documentElement.classList.remove('pdf-capture')
    window.dispatchEvent(new Event('afterprint'))
  }
}
