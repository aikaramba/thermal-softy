import { COIN_MAP, COIN_MAP_ASIC2 } from '@shared/protocol/tables.generated'

/**
 * Camera model flags, hand-ported from the original HomeViewModel.HandelStatusPage
 * (status page 00.00) and DiagnosticViewModel (module index ranges). Many screens
 * show or hide controls based on these.
 */
export type Coin = Record<string, any>

export function emptyCoin(connect: 'USB2' | 'USB3' | 'None' = 'None'): Coin {
  return { CoinType: 'View', CoinFunc: 'Enhance', CommObj: 0, CoinIndex: -1, CoinName: '', connect }
}

/** Apply a status page reply (`55 AA 13 00 00 ...`, 24 bytes) to the model flags. */
export function applyStatusPage(coin: Coin, d: Uint8Array): Coin {
  if (d.length !== 24) return coin
  const idx = d[5]
  const type = d[6]
  const c: Coin = { ...coin }
  if (type === 4) c.IsASIC2 = true
  c.CommObj = type
  c.IsMINI212Pro = type === 5 && idx === 60
  c.Isitl612pro = (idx === 52 || idx === 53) && type === 4
  c.IsIGS = (idx === 54 || idx === 55) && (type === 4 || type === 5)
  c.IsITL612 = idx === 44 && type === 4
  c.IsMINI212 = (idx === 60 || idx === 61 || idx === 66) && type === 4
  c.IsMINI212A = idx === 66 && type === 4
  c.IsTwinI212 = [58, 59, 64, 65].includes(idx)
  c.IsTwin612 = idx === 48 || idx === 49
  c.IsTwin612View = idx === 48
  c.IsTwin612Temp = idx === 49
  c.IsiTL610 = (idx === 62 || idx === 63) && type === 4
  c.IsCOIN1212 = (idx === 64 || idx === 65) && type === 4
  c.IsTwin412 = idx === 46 || idx === 47
  c.IsPlug1212 = idx === 31 || idx === 32
  c.IsPlug617 = idx === 10 || idx === 11 || idx === 45
  c.IsPlug612 = idx === 8 || idx === 9
  // DiagnosticViewModel module-index ranges
  const inR = (a: number, b: number): boolean => idx >= a && idx <= b
  c.CoinIndex = idx
  c.IsPlug417 = inR(0, 1) || idx === 4 || inR(17, 20) || idx === 22
  c.IsCoin612 = inR(33, 36) || [43, 44, 48, 49].includes(idx)
  c.IsAsic1 = !c.IsASIC2 && c.CommObj !== 5 && (inR(35, 38) || inR(40, 44) || inR(46, 55))
  c.IsCoin417 = inR(2, 3) || inR(40, 42) || inR(46, 47)
  c.IsiHA417W = idx === 42
  c.IsCoin412 = inR(12, 13)
  c.IsCoin212 = idx === 37 || idx === 38
  c.IsSnap625 = idx === 50 || idx === 51
  c.CoinFunc = idx >= 35 && idx !== 45 ? 'Normal' : 'Enhance'
  // UpdateCoinType: model table decides thermometry vs view
  const entry = (c.IsASIC2 ? COIN_MAP_ASIC2 : COIN_MAP)[idx]
  if (entry) {
    c.CoinName = entry[0]
    c.CoinType = entry[1] === 'Thermometry' ? 'Thermometry' : 'View'
    c.IsThermometry = entry[1] === 'Thermometry'
    c.IsView = !c.IsThermometry
  }
  return c
}
