// Leitura de faturas por fotografia, 100% no telemóvel e gratuita:
//  1) código QR da fatura (NIF, data, total, ATCUD — dados oficiais e exatos);
//  2) texto do talão por OCR (Tesseract, em português) para os artigos.
// A imagem nunca sai do dispositivo para este passo; só se descarregam (uma vez) os ficheiros do OCR.
import jsQR from 'jsqr'
import { sanitizeParsed, type InventoryProduct, type ParsedReceipt } from '@shared/receipt-logic'
import { mergeQr, parsePtQr, parseReceiptText, type PtQr } from './receiptText'

export type Progress = (pct: number, stage: string) => void

async function toCanvas(blob: Blob, maxSide: number): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(blob)
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height))
  const c = document.createElement('canvas')
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale)
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height)
  ctx.drawImage(bmp, 0, 0, c.width, c.height)
  return c
}

/** Procura o código QR na imagem inteira e, se falhar, em zonas e escalas diferentes. */
export function findQr(canvas: HTMLCanvasElement): PtQr | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const tries: [number, number, number, number][] = [[0, 0, 1, 1], [0, 0.5, 1, 0.5], [0, 0.66, 1, 0.34], [0, 0, 1, 0.5]]
  for (const [x, y, w, h] of tries) {
    const sx = Math.floor(canvas.width * x), sy = Math.floor(canvas.height * y), sw = Math.floor(canvas.width * w), sh = Math.floor(canvas.height * h)
    const img = ctx.getImageData(sx, sy, sw, sh)
    const r = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' })
    const q = parsePtQr(r?.data)
    if (q) return q
  }
  return null
}

export async function readReceiptLocally(blob: Blob, inventory: InventoryProduct[], knownStores: Map<string, string>, onProgress?: Progress): Promise<ParsedReceipt> {
  onProgress?.(5, 'A procurar o código QR…')
  const canvas = await toCanvas(blob, 2200)
  let qr = findQr(canvas)
  if (!qr) qr = findQr(await toCanvas(blob, 1100))   // QR pequenos leem-se melhor numa escala menor

  onProgress?.(15, 'A preparar a leitura do texto…')
  const { createWorker } = await import('tesseract.js')
  const worker = await createWorker('por', 1, {
    logger: (m: { status: string; progress: number }) => {
      if (m.status === 'recognizing text') onProgress?.(30 + Math.round(m.progress * 65), 'A ler o talão…')
      else if (/loading|initializ/.test(m.status)) onProgress?.(15 + Math.round(m.progress * 15), 'A preparar a leitura do texto (só demora na primeira vez)…')
    },
  })
  try {
    const { data } = await worker.recognize(canvas)
    let parsed = mergeQr(parseReceiptText(data.text), qr)
    // Nome da loja já conhecido por este NIF (aprendido nas faturas anteriores)
    const known = parsed.store_tax_id ? knownStores.get(parsed.store_tax_id) : undefined
    if (known) parsed = { ...parsed, store_name: known }
    if (!qr) parsed.warnings.push('Não foi possível ler o código QR: confirme a data e o total.')
    onProgress?.(100, 'Concluído')
    // O texto lido fica guardado com a fatura, para consulta na revisão.
    return Object.assign(sanitizeParsed(parsed, inventory), { ocr_text: data.text.slice(0, 8000), qr_read: !!qr })
  } finally {
    await worker.terminate()
  }
}
