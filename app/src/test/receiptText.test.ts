import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { mergeQr, parsePtQr, parseReceiptText } from '@/lib/receiptText'

const continente = `
CONTINENTE BOM DIA
MODELO CONTINENTE HIPERMERCADOS SA
NIF: 502011475
Fatura Simplificada FS 0123/45678
Data: 23-11-2026 18:42
LEITE MIMOSA M/G 1L          0,99 B
2 X 0,99
ARROZ CIGALA AGULHA 1KG       2,58 C
BANANA
0,850 kg x 1,39 EUR/kg        1,18 C
DETERG SKIP LIQ 40D           9,99 A
Poupanca Imediata            -2,00
SACO PLASTICO                 0,10 A
TOTAL A PAGAR                13,83
CARTAO DEBITO                13,83
IVA 6%   0,15
ATCUD: JJ4K3M-12345
`
const mercadona = `MERCADONA, S.A.
A-46103834
AV. DA BOAVISTA 1234, PORTO
FATURA SIMPLIFICADA 2026-123-456789
23/11/2026 19:05
Descrição  P.Unit  Importe
6 LEITE MEIO GORDO 1L 0,99 5,94
1 OVOS M 12 UN 2,49
2 IOGURTE NATURAL 0,35 0,70
TOTAL (€) 9,13
TARJETA BANCARIA 9,13`

describe('código QR das faturas', () => {
  it('interpreta NIF, data, total e ATCUD', () => {
    const q = parsePtQr('A:502011475*B:999999990*C:PT*D:FS*E:N*F:20261123*G:FS 0123/45678*H:JJ4K3M-12345*I1:PT*I7:10.00*I8:2.30*N:2.45*O:13.83*Q:a1b2*R:1234')
    expect(q).toEqual({ nif: '502011475', buyerNif: null, date: '2026-11-23', docId: 'FS 0123/45678', atcud: 'JJ4K3M-12345', total: 13.83, taxes: 2.45 })
  })
  it('ignora QR que não são de faturas', () => { expect(parsePtQr('https://exemplo.pt')).toBeNull() })
})

describe('texto de talões (OCR)', () => {
  const c = parseReceiptText(continente, '2026-11-29')
  it('cabeçalho', () => {
    expect(c.store_name).toBe('Continente')
    expect(c.store_tax_id).toBe('502011475')
    expect(c.purchase_date).toBe('2026-11-23')
    expect(c.total_paid).toBe(13.83)
    expect(c.document_number).toBe('JJ4K3M-12345')
  })
  it('artigos, quantidades, pesos e descontos', () => {
    expect(c.items.map((i) => [i.name, i.quantity, i.line_total])).toEqual([
      ['LEITE MIMOSA M/G 1L', 2, 1.98],
      ['ARROZ CIGALA AGULHA 1KG', 1, 2.58],
      ['BANANA', 0.85, 1.18],
      ['DETERG SKIP LIQ 40D', 1, 7.99],
      ['SACO PLASTICO', 1, 0.1],
    ])
    expect(c.items[0].unit_price).toBe(0.99)
    expect(c.items[2].unit).toBe('kg')
    expect(c.items[3].discount).toBe(2)
  })
  it('a soma dos artigos concilia com o total', () => {
    expect(Math.round(c.items.reduce((s, i) => s + (i.line_total ?? 0), 0) * 100) / 100).toBe(c.total_paid)
  })
  it('formato Mercadona (quantidade à cabeça)', () => {
    const m = parseReceiptText(mercadona, '2026-11-29')
    expect(m.store_name).toBe('Mercadona')
    expect(m.purchase_date).toBe('2026-11-23')
    expect(m.total_paid).toBe(9.13)
    expect(m.items.map((i) => [i.name, i.quantity, i.unit_price, i.line_total])).toEqual([
      ['LEITE MEIO GORDO 1L', 6, 0.99, 5.94], ['OVOS M 12 UN', 1, 2.49, 2.49], ['IOGURTE NATURAL', 2, 0.35, 0.7]])
  })
  it('texto ilegível não inventa artigos', () => {
    const r = parseReceiptText('##@@ ~~ ..\n?? ;;', '2026-11-29')
    expect(r.items).toHaveLength(0)
    expect(r.total_paid).toBeNull()
    expect(r.warnings.join(' ')).toMatch(/Introduza-os à mão/)
  })
  it('o QR prevalece sobre o texto', () => {
    const r = mergeQr({ ...c, total_paid: 13.38, purchase_date: null }, parsePtQr('A:502011475*B:999999990*F:20261123*G:FS 1*H:JJ4K3M-12345*O:13.83'))
    expect(r.total_paid).toBe(13.83)
    expect(r.purchase_date).toBe('2026-11-23')
    expect(r.warnings.join(' ')).toMatch(/difere do código QR/)
  })
})

describe('texto real do OCR (Tesseract): talão nítido, foto inclinada/desfocada e leitura no navegador', () => {
  for (const f of ['ocr-continente-limpo.txt', 'ocr-continente-foto.txt', 'ocr-continente-navegador.txt']) {
    it(f, () => {
      const r = parseReceiptText(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'), '2026-11-29')
      expect(r.store_name).toBe('Continente')
      expect(r.purchase_date).toBe('2026-11-23')
      expect(r.total_paid).toBe(13.83)
      expect(r.document_number).toBe('JJ4K3M-12345')
      expect(r.items).toHaveLength(5)
      expect(Math.round(r.items.reduce((s, i) => s + (i.line_total ?? 0), 0) * 100) / 100).toBe(13.83)
    })
  }
})
