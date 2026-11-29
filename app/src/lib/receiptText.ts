// Leitura gratuita de talões no próprio telemóvel: interpretação do texto (OCR) e do código QR
// obrigatório nas faturas portuguesas. Funções puras — testadas em src/test/receiptText.test.ts.
import type { ParsedItem, ParsedReceipt } from '@shared/receipt-logic'
import { storeChainOf, storeLabel } from './stores'

// ---------------------------------------------------------------- código QR (Portaria 195/2020)
export type PtQr = { nif: string | null; buyerNif: string | null; date: string | null; docId: string | null; atcud: string | null; total: number | null; taxes: number | null }

/** Interpreta o código QR das faturas portuguesas: campos "LETRA:valor" separados por "*". */
export function parsePtQr(text: string | null | undefined): PtQr | null {
  if (!text || !/^A:\d{9}\*/.test(text.trim())) return null
  const f: Record<string, string> = {}
  for (const part of text.trim().split('*')) {
    const i = part.indexOf(':')
    if (i > 0) f[part.slice(0, i)] = part.slice(i + 1)
  }
  const d = f.F && /^\d{8}$/.test(f.F) ? `${f.F.slice(0, 4)}-${f.F.slice(4, 6)}-${f.F.slice(6, 8)}` : null
  const n = (v?: string) => (v && Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null)
  return {
    nif: f.A ?? null, buyerNif: f.B && f.B !== '999999990' ? f.B : null, date: d, docId: f.G ?? null,
    atcud: f.H && f.H !== '0' ? f.H : null, total: n(f.O), taxes: n(f.N),
  }
}

// ---------------------------------------------------------------- texto do talão
const AMOUNT = String.raw`-?\d{1,4}[.,]\d{2}`
const r2 = (n: number) => Math.round(n * 100) / 100
const num = (s: string) => Number(s.replace(/\s/g, '').replace(',', '.'))

const STOP = /^(sub-?total|total|a pagar|valor a pagar|total a pagar|total eur|total €)\b/i
const SKIP = /\b(nif|contribuinte|contrib\.?|n\.?\s?º?\s?contr|fatura|factura|simplificada|original|duplicado|data|hora|operador|caixa|loja|tel\.?|telefone|morada|capital social|conservat|matr[ií]cula|www\.|obrigad|atendid|cliente|cart[aã]o cliente|saldo|acumul|pontos|taxa|iva|incid|ref\.?\s?doc|processad|programa|certificad|atcud|qr)\b/i
const DISCOUNT = /\b(desc(onto)?|poupan[cç]a|promo(cao|ção)?|cup[aã]o|vale|oferta|redu[cç][aã]o|cart[aã]o)\b/i
const PAYMENT = /(multibanco|mb way|mbway|visa|mastercard|maestro|cart[aã]o (de )?(d[eé]bito|cr[eé]dito)|numer[aá]rio|dinheiro|contactless)/i

function cleanLine(l: string) {
  return l
    .replace(/[|¦]/g, ' ')
    .replace(/(\d)\s*,\s*(\d{2})\b/g, '$1,$2')     // "1 ,29" → "1,29"
    .replace(/(\d)\s*\.\s*(\d{2})\b/g, '$1.$2')
    .replace(/\b([A-F])\s?€/g, '$1')               // "1,18 C€" (ruído do OCR)
    .replace(/[\s/\\|€_~.:;'"`]+$/, '')            // lixo no fim da linha ("2,58 /€")
    .replace(/(\d{1,4})\s(\d{2})(\s[A-F])?$/, '$1,$2$3') // vírgula perdida: "2 58" → "2,58"
    .replace(/\s+/g, ' ')
    .trim()
}

function findDate(lines: string[], today: string): string | null {
  for (const l of lines) {
    let m = l.match(/\b(20\d{2})[-/.](\d{2})[-/.](\d{2})\b/)
    let iso = m ? `${m[1]}-${m[2]}-${m[3]}` : null
    if (!iso) { m = l.match(/\b(\d{2})[-/.](\d{2})[-/.](20\d{2}|\d{2})\b/); if (m) iso = `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2]}-${m[1]}` }
    if (iso && !Number.isNaN(Date.parse(iso)) && Number(iso.slice(5, 7)) <= 12 && iso <= today) return iso
  }
  return null
}

/**
 * Interpreta o texto de um talão de supermercado português obtido por OCR.
 * Não inventa valores: o que não for reconhecido com segurança fica de fora (e é avisado),
 * para ser corrigido na página de revisão.
 */
export function parseReceiptText(raw: string, today = new Date().toISOString().slice(0, 10)): ParsedReceipt {
  const lines = raw.split(/\r?\n/).map(cleanLine).filter(Boolean)
  const warnings: string[] = []
  const items: ParsedItem[] = []
  const header = lines.slice(0, 8).join(' ')
  const chain = storeChainOf(header)
  const store = chain !== 'outros' ? storeLabel(chain) : (lines.find((l) => /^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ .,&'-]{3,}$/.test(l)) ?? null)
  const nif = raw.match(/(?:NIF|contribuinte|contrib\.?)\D{0,6}(\d{3}\s?\d{3}\s?\d{3})/i)?.[1]?.replace(/\s/g, '') ?? null
  const atcudM = raw.match(/ATCUD\s*[:.]?\s*([A-Z0-9]{4,})\s*-\s*(\d+)/i)
  const atcud = atcudM ? `${atcudM[1]}-${atcudM[2]}` : null
  const payment = raw.match(PAYMENT)?.[1] ?? null

  let total: number | null = null
  let pendingName: string | null = null
  const push = (it: Partial<ParsedItem> & { name: string }) => items.push({
    raw_text: it.raw_text ?? it.name, name: it.name, quantity: it.quantity ?? 1, unit: it.unit ?? 'un', unit_price: it.unit_price ?? null,
    line_total: it.line_total ?? null, discount: it.discount ?? null, is_return: it.is_return ?? false, category_hint: null,
    product_match_id: null, match_confidence: null,
  })

  let started = false
  for (const line of lines) {
    // Total → fim da lista de artigos
    if (STOP.test(line) && !/sub-?total/i.test(line.slice(0, 9))) {
      const m = line.match(new RegExp(`(${AMOUNT})\\s*(?:€|EUR)?\\s*$`, 'i'))
      if (m && total === null) total = r2(num(m[1]))
      if (started || total !== null) break
      continue
    }
    if (/sub-?total/i.test(line)) continue

    // "2 X 0,99" | "0,850 kg x 1,39 EUR/kg  1,18" → quantidade do artigo anterior
    const q = line.match(new RegExp(String.raw`^(\d+(?:[.,]\d{1,3})?)\s*(kg|un|uni)?\s*[xX*]\s*(\d+[.,]\d{2,3})\s*(?:€|EUR)?\s*(?:/\s*(kg|un))?(?:\s+(${AMOUNT}))?(?:\s*[A-F])?$`, 'i'))
    if (q) {
      const qty = num(q[1]), unitPrice = num(q[3]), lt = q[5] ? r2(num(q[5])) : null
      const isKg = /kg/i.test(q[2] ?? '') || /kg/i.test(q[4] ?? '') || !Number.isInteger(qty)
      if (pendingName) {
        push({ name: pendingName, raw_text: `${pendingName} ${line}`, quantity: qty, unit: isKg ? 'kg' : 'un', unit_price: unitPrice, line_total: lt ?? r2(qty * unitPrice) })
        pendingName = null
      } else if (items.length) {
        const prev = items[items.length - 1]
        // Se a linha do artigo mostrava o preço unitário, o total da linha é quantidade × preço.
        if (lt !== null) prev.line_total = lt
        else if (prev.line_total !== null && Math.abs(prev.line_total - unitPrice) < 0.005 && qty !== 1) prev.line_total = r2(qty * unitPrice)
        prev.quantity = qty; prev.unit = isKg ? 'kg' : 'un'; prev.unit_price = unitPrice
        prev.raw_text = `${prev.raw_text} ${line}`
      }
      started = true
      continue
    }

    const pm = line.match(new RegExp(`^(.*?[A-Za-zÀ-ÿ].*?)\\s+(${AMOUNT})\\s*(?:€|EUR)?\\s*(?:[A-F]|\\d{1,2}\\s?%|\\*)?$`, 'i'))
    if (!pm) {
      // Linha só com nome (o preço vem na linha seguinte com "qtd x preço")
      if (started && /[A-Za-zÀ-ÿ]{3}/.test(line) && !SKIP.test(line) && !PAYMENT.test(line) && line.length <= 48) pendingName = line
      continue
    }
    let name = pm[1].trim()
    const amount = r2(num(pm[2]))
    if (SKIP.test(name) || PAYMENT.test(name)) continue

    // Desconto associado ao artigo anterior
    if (DISCOUNT.test(name) && items.length && (amount < 0 || /desc|poupan|promo|cup|vale/i.test(name))) {
      const prev = items[items.length - 1]
      const d = Math.abs(amount)
      prev.discount = r2((prev.discount ?? 0) + d)
      if (prev.line_total !== null) prev.line_total = r2(prev.line_total - d)
      prev.raw_text = `${prev.raw_text} | ${line}`
      continue
    }

    // Formato "6 LEITE MEIO GORDO 0,99 5,94" (quantidade à cabeça e preço unitário)
    let quantity: number | null = 1, unitPrice: number | null = null
    const lead = name.match(new RegExp(`^(\\d{1,3})\\s+(.+?)(?:\\s+(${AMOUNT}))?$`))
    if (lead && Number(lead[1]) > 0 && Number(lead[1]) < 200) {
      quantity = Number(lead[1]); name = lead[2]
      if (lead[3]) unitPrice = num(lead[3])
    } else {
      const tailUnit = name.match(new RegExp(`^(.+?)\\s+(${AMOUNT})$`))
      if (tailUnit) { name = tailUnit[1]; unitPrice = num(tailUnit[2]) }
    }
    if (unitPrice !== null && quantity && Math.abs(unitPrice * quantity - amount) > 0.02) unitPrice = null  // incoerente: não usar
    pendingName = null
    started = true
    push({ name, raw_text: line, quantity, unit_price: unitPrice ?? (quantity === 1 ? amount : null), line_total: amount, is_return: amount < 0 })
  }

  if (pendingName) warnings.push(`Não foi possível ler o preço de “${pendingName}”.`)
  const date = findDate(lines, today)
  if (!items.length) warnings.push('Não foi possível identificar os artigos. Introduza-os à mão ou fotografe de novo com mais luz.')
  else warnings.push('Leitura feita no telemóvel: confirme os nomes, quantidades e valores dos artigos.')

  return {
    store_name: store, store_tax_id: nif, document_number: atcud, purchase_date: date, total_paid: total,
    total_discount: null, payment_method: payment, items, warnings,
  }
}

/** Junta a leitura do QR (fiável) com a do texto (melhor esforço). */
export function mergeQr(parsed: ParsedReceipt, qr: PtQr | null): ParsedReceipt {
  if (!qr) return parsed
  const warnings = parsed.warnings.filter((w) => !/data da compra|total pago/.test(w))
  if (parsed.total_paid !== null && qr.total !== null && Math.abs(parsed.total_paid - qr.total) > 0.01) {
    warnings.push(`O total lido no texto (${parsed.total_paid.toFixed(2)} €) difere do código QR (${qr.total.toFixed(2)} €): foi usado o do QR.`)
  }
  return {
    ...parsed,
    store_tax_id: qr.nif ?? parsed.store_tax_id,
    purchase_date: qr.date ?? parsed.purchase_date,
    total_paid: qr.total ?? parsed.total_paid,
    document_number: qr.atcud ?? (qr.docId ? qr.docId : parsed.document_number),
    warnings,
  }
}
