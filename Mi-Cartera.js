// Mi Cartera v2 — widget + app para Scriptable (iPhone)
// Precios: Yahoo Finance (gratis, sin clave, no oficial). USD→EUR incluido.
// Uso educativo, no es asesoramiento financiero.
//
// Datos en iCloud Drive › Scriptable › cartera.json (posiciones, efectivo, alertas…)
// - Toca el widget → app con gráficos, datos clave, noticias, alertas y edición.
// - Atajo "notificación de Trade Republic" → pasa el texto a este script y apunta la compra/venta.

// ================= 1) VALORES INICIALES (solo la primera vez) =================
const INICIAL = {
  version: 2,
  modoPct: "hoy",            // "hoy" o "compra" (se cambia desde la app)
  efectivo: 0,               // € en efectivo
  interes: 2.5,              // % de interés del efectivo (la etiqueta de TR)
  posiciones: [   // ejemplo: cámbialas desde la app (Editar / Añadir posición)
    { nombre: "S&P 500 (ETF)", nombreTR: "", simbolo: "CSPX.AS", isin: "IE00B5BMR087", cantidad: 1, precioMedio: 500 },
  ],
  favoritos: [              // valores que sigues sin tenerlos (búscalos y añádelos desde la app)
    { nombre: "S&P 500", simbolo: "^GSPC" },
    { nombre: "Bitcoin", simbolo: "BTC-EUR" },
  ],
  alertas: [],               // { id, simbolo, tipo: "hoy_baja"|"hoy_sube"|"precio_bajo"|"precio_sobre", valor }
  alertasAvisadas: {},       // id -> "AAAA-MM-DD"
  notas: {},                // tus notas por valor (por qué compraste, objetivo…)
  movimientos: [],           // historial de lo apuntado desde notificaciones
  pendientes: [],            // notificaciones que no supe leer
}
const VERSION = "2026-12-05.3"
// Auto-actualización: si hay URL, el script se baja la última versión él solo (cada 3 h, al abrir la app o el widget)
const URL_ACTUALIZAR = "https://raw.githubusercontent.com/danilson777/mi-cartera-widget/main/Mi-Cartera.js"
const REFRESCO_MIN = 15
const NOMBRE_SCRIPT = Script.name()

// ================= Ficheros =================
const fm = (() => { try { return FileManager.iCloud() } catch (e) { return FileManager.local() } })()
const DIR = fm.documentsDirectory()
const RUTA = fm.joinPath(DIR, "cartera.json")
const RUTA_CACHE = fm.joinPath(DIR, "cartera-cache.json")
const RUTA_CRUMB = fm.joinPath(DIR, "cartera-yahoo.json")

async function leerJSON(ruta, def) {
  try {
    if (!fm.fileExists(ruta)) return def
    if (fm.isFileStoredIniCloud && fm.isFileStoredIniCloud(ruta)) await fm.downloadFileFromiCloud(ruta)
    return JSON.parse(fm.readString(ruta))
  } catch (e) { return def }
}
const guardarJSON = (ruta, d) => fm.writeString(ruta, JSON.stringify(d, null, 2))

async function cargarEstado() {
  let e = await leerJSON(RUTA, null)
  if (Array.isArray(e)) e = { ...INICIAL, posiciones: e }          // viene de la v1
  if (!e || typeof e !== "object") e = JSON.parse(JSON.stringify(INICIAL))
  for (const k of Object.keys(INICIAL)) if (e[k] === undefined) e[k] = JSON.parse(JSON.stringify(INICIAL[k]))
  // Precio en € de Fráncfort (más parecido a Trade Republic); el de EE. UU. queda de respaldo y para los datos clave
  const EN_EUROS = { NVDA: "NVD.F" }
  for (const p of e.posiciones) if (EN_EUROS[p.simbolo] && !p.simboloRespaldo) {
    const viejo = p.simbolo; p.simboloRespaldo = viejo; p.simbolo = EN_EUROS[viejo]
    for (const a of e.alertas || []) if (a.simbolo === viejo) a.simbolo = p.simbolo
    if (e.notas && e.notas[viejo]) { e.notas[p.simbolo] = e.notas[viejo]; delete e.notas[viejo] }
  }
  guardarJSON(RUTA, e)
  return e
}

// ================= Formato =================
function num(n, dec = 2) {
  if (n == null || isNaN(n)) return "–"
  const s = Math.abs(n).toFixed(dec).split(".")
  s[0] = s[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".")
  return (n < 0 ? "-" : "") + s.join(",")
}
const eur = (n, d = 2) => num(n, d) + " €"
const pct = n => (n == null || isNaN(n)) ? "–" : num(Math.abs(n), 2) + " %"
const flecha = n => (n >= 0 ? "▲ " : "▼ ")
const hoyISO = () => new Date().toISOString().slice(0, 10)
const parseNum = s => { s = String(s).trim(); if (/,\d+$/.test(s) || /\.\d{3}(,|$)/.test(s)) s = s.replace(/\./g, "").replace(",", "."); return parseFloat(s) }

// ================= Yahoo Finance =================
const UA = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" }
async function getJSON(url, extra) {
  const r = new Request(url); r.headers = { ...UA, ...(extra || {}) }; r.timeoutInterval = 20
  return await r.loadJSON()
}

// series: { t:[ms], c:[precio], meta }
async function serie(simbolo, range, interval) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(simbolo)}?range=${range}&interval=${interval}&includePrePost=false`
  const j = await getJSON(url)
  const res = j && j.chart && j.chart.result && j.chart.result[0]
  if (!res || !res.meta) throw new Error("sin datos " + simbolo)
  const ts = res.timestamp || [], cl = (res.indicators && res.indicators.quote && res.indicators.quote[0] && res.indicators.quote[0].close) || []
  const t = [], c = []
  ts.forEach((x, i) => { if (cl[i] != null) { t.push(x * 1000); c.push(cl[i]) } })
  return { t, c, meta: res.meta }
}

async function buscarPorISIN(isin) {
  const j = await getJSON(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(isin)}&quotesCount=5&newsCount=0`)
  const q = (j && j.quotes) || []
  return q.length ? q[0].symbol : null
}

async function noticias(simbolo) {
  try {
    const j = await getJSON(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(simbolo)}&quotesCount=0&newsCount=6`)
    return ((j && j.news) || []).map(n => ({ titulo: n.title, fuente: n.publisher, url: n.link, fecha: (n.providerPublishTime || 0) * 1000 }))
  } catch (e) { return [] }
}

// Datos clave (PER, valor empresa, bid/ask, fechas): Yahoo pide cookie + "crumb". Si falla, se ocultan.
async function crumb(forzar) {
  const c = await leerJSON(RUTA_CRUMB, null)
  if (!forzar && c && c.crumb && Date.now() - c.fecha < 12 * 3600e3) return c
  const r = new Request("https://fc.yahoo.com"); r.headers = UA
  try { await r.load() } catch (e) {}
  const cookies = ((r.response && r.response.cookies) || []).map(k => k.name + "=" + k.value).join("; ")
  const r2 = new Request("https://query2.finance.yahoo.com/v1/test/getcrumb"); r2.headers = { ...UA, Cookie: cookies }
  const cr = (await r2.loadString()).trim()
  if (!cr || cr.length > 30 || cr.includes("<")) throw new Error("sin crumb")
  const out = { crumb: cr, cookies, fecha: Date.now() }
  guardarJSON(RUTA_CRUMB, out)
  return out
}
async function datosClave(simbolos) {
  for (const intento of [false, true]) {
    try {
      const c = await crumb(intento)
      const j = await getJSON(`https://query2.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(simbolos.join(","))}&crumb=${encodeURIComponent(c.crumb)}`, { Cookie: c.cookies })
      const out = {}
      for (const q of (j && j.quoteResponse && j.quoteResponse.result) || []) out[q.symbol] = q
      return out
    } catch (e) {}
  }
  return {}
}

// Tipos de cambio: cuántas unidades de la moneda vale 1 €
const fxCache = {}
async function fxSerie(moneda, range, interval) {
  const k = moneda + range + interval
  if (!fxCache[k]) fxCache[k] = serie("EUR" + moneda + "=X", range, interval)
  return fxCache[k]
}
function valorEn(serieFx, t) { // último valor con tiempo <= t
  const { t: ts, c } = serieFx
  if (!ts.length) return serieFx.meta.regularMarketPrice
  let lo = 0, hi = ts.length - 1
  if (t <= ts[0]) return c[0]
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ts[m] <= t) lo = m; else hi = m - 1 }
  return c[lo]
}
// Pasa una serie a euros (punto a punto con su tipo de cambio)
async function serieEUR(simbolo, range, interval) {
  const s = await serie(simbolo, range, interval)
  if (simbolo.startsWith("^")) { const m = s.meta; return { ...s, precio: m.regularMarketPrice, previo: m.chartPreviousClose ?? m.previousClose, monedaOrig: "pts" } } // índices: en puntos
  let mon = s.meta.currency || "EUR", div = 1
  if (mon === "GBp" || mon === "GBX") { mon = "GBP"; div = 100 }
  const m = s.meta
  if (mon === "EUR") return { ...s, precio: m.regularMarketPrice / div, previo: (m.chartPreviousClose ?? m.previousClose) / div, monedaOrig: m.currency }
  const fx = await fxSerie(mon, range, interval)
  const fxAhora = fx.meta.regularMarketPrice
  return {
    t: s.t, c: s.c.map((v, i) => v / div / valorEn(fx, s.t[i])), meta: m, monedaOrig: m.currency, fxAhora,
    precio: m.regularMarketPrice / div / fxAhora,
    previo: (m.chartPreviousClose ?? m.previousClose) != null ? (m.chartPreviousClose ?? m.previousClose) / div / valorEn(fx, s.t[0] || Date.now()) : null,
  }
}

const RANGOS = { "1D": ["1d", "5m"], "1S": ["5d", "30m"], "1M": ["1mo", "1d"], "1A": ["1y", "1d"], "Máx": ["max", "1wk"] }

// Resuelve símbolos de fondos por ISIN (se guarda en el fichero)
async function resolverSimbolos(estado) {
  let cambio = false
  for (const p of estado.posiciones) {
    if (!p.simbolo && p.isin) {
      try { const s = await buscarPorISIN(p.isin); if (s) { p.simbolo = s; cambio = true } } catch (e) {}
    }
  }
  if (cambio) guardarJSON(RUTA, estado)
}

// Serie plana para posiciones con precio manual
const planaManual = p => ({ t: [Date.now() - 864e5, Date.now()], c: [p.precioManual, p.precioManual], precio: p.precioManual, previo: p.precioManual, manual: true })

async function seriePos(p, rango) {
  const [r, i] = RANGOS[rango]
  try { if (p.simbolo) return await serieEUR(p.simbolo, r, i) } catch (e) {}
  try { if (p.simboloRespaldo) return await serieEUR(p.simboloRespaldo, r, i) } catch (e) {}
  if (p.precioManual != null) return planaManual(p)
  return null
}

// ================= Cálculos de cartera =================
function calcular(estado, series) { // series: simbolo|nombre -> serie del rango de referencia
  const filas = estado.posiciones.map(p => {
    const s = series[p.simbolo || p.nombre]
    const precio = s ? s.precio : null
    const valor = precio != null ? p.cantidad * precio : null
    const invertido = p.cantidad * p.precioMedio
    const previo = s && s.previo != null ? s.previo : null
    return {
      ...p, serie: s, precio, valor, invertido,
      gan: valor != null ? valor - invertido : null,
      ganPct: valor != null && invertido ? (valor / invertido - 1) * 100 : null,
      hoy: valor != null && previo ? p.cantidad * (precio - previo) : null,
      hoyPct: precio != null && previo ? (precio / previo - 1) * 100 : null,
    }
  })
  const ok = filas.filter(f => f.valor != null)
  const total = ok.reduce((a, f) => a + f.valor, 0)
  const invertido = ok.reduce((a, f) => a + f.invertido, 0)
  const hoy = ok.reduce((a, f) => a + (f.hoy || 0), 0)
  return {
    filas, total, invertido, hoy,
    hoyPct: total - hoy ? hoy / (total - hoy) * 100 : null,
    gan: total - invertido, ganPct: invertido ? (total / invertido - 1) * 100 : null,
    incompleto: ok.length < filas.length,
  }
}

// ================= Alertas =================
async function revisarAlertas(estado, res) {
  const hoy = hoyISO()
  let cambio = false
  for (const a of estado.alertas || []) {
    if (estado.alertasAvisadas[a.id] === hoy) continue
    let f = res.filas.find(x => x.simbolo === a.simbolo || x.nombre === a.simbolo)
    if (!f) { // alerta de un favorito: busca su precio
      try { const s1 = await seriePos({ simbolo: a.simbolo }, "1D"); const fav = (estado.favoritos || []).find(x => x.simbolo === a.simbolo)
        f = { nombre: fav ? fav.nombre : a.simbolo, simbolo: a.simbolo, precio: s1.precio, hoyPct: s1.previo ? (s1.precio / s1.previo - 1) * 100 : null } } catch (e) { continue }
    }
    if (!f || f.precio == null) continue
    let salta = false, msg = ""
    if (a.tipo === "hoy_baja" && f.hoyPct != null && f.hoyPct <= -Math.abs(a.valor)) { salta = true; msg = `${f.nombre} baja ${pct(f.hoyPct)} hoy (${eur(f.precio)})` }
    if (a.tipo === "hoy_sube" && f.hoyPct != null && f.hoyPct >= Math.abs(a.valor)) { salta = true; msg = `${f.nombre} sube ${pct(f.hoyPct)} hoy (${eur(f.precio)})` }
    if (a.tipo === "precio_bajo" && f.precio <= a.valor) { salta = true; msg = `${f.nombre} ha bajado de ${eur(a.valor)}: ahora ${eur(f.precio)}` }
    if (a.tipo === "precio_sobre" && f.precio >= a.valor) { salta = true; msg = `${f.nombre} ha superado ${eur(a.valor)}: ahora ${eur(f.precio)}` }
    if (salta) {
      const n = new Notification(); n.title = "Alerta de cartera"; n.body = msg
      n.openURL = URLScheme.forRunningScript() + "?ver=" + encodeURIComponent(f.simbolo || f.nombre)
      try { await n.schedule() } catch (e) {}
      estado.alertasAvisadas[a.id] = hoy; cambio = true
    }
  }
  if (cambio) guardarJSON(RUTA, estado)
}

// ================= Leer notificaciones de Trade Republic =================
// El Atajo pasa el texto de la notificación. Formato aún sin confirmar: lector genérico.
function leerNotificacion(texto, estado) {
  const t = String(texto || "").replace(/\s+/g, " ").trim()
  if (!t) return null
  // Formato real de TR (04-12-2026): "Tu orden Comprar de 3 × Physical Gold USD (Acc) ha sido ejecutada por 203,66 €"
  // "por X €" es el IMPORTE TOTAL, no el precio por acción.
  const tr = t.match(/orden\s+(Comprar|Vender|Compra|Venta)\s+de\s+([\d.,]+)\s*[×x]\s*(.+?)\s+ha sido ejecutada por\s+([\d.,]+)\s*€/i)
  if (tr) {
    const cantidad = parseNum(tr[2]), importe = parseNum(tr[4]), nombreTR = tr[3].trim()
    const n = nombreTR.toLowerCase()
    const pos = estado.posiciones.find(p => [p.nombreTR, p.nombre].filter(Boolean).some(x => x.toLowerCase() === n))
      || estado.posiciones.find(p => [p.nombreTR, p.nombre].filter(Boolean).some(x => n.includes(x.toLowerCase()) || x.toLowerCase().includes(n)))
    return { tipo: /vend|venta/i.test(tr[1]) ? "venta" : "compra", cantidad, precio: importe / cantidad, importe, pos, nombreTR, texto: t }
  }
  const venta = /\b(venta|vendid|vend[ií]|sell|sold|verkauf)/i.test(t)
  const compra = /\b(compra|comprad|compr[oó]|buy|bought|kauf|plan de inversi|sparplan|ahorro)/i.test(t)
  if (!venta && !compra) return null
  const dinero = [...t.matchAll(/(\d{1,3}(?:[.\s]\d{3})*(?:,\d+)?|\d+(?:[.,]\d+)?)\s?(?:€|EUR)/gi)].map(m => parseNum(m[1].replace(/\s/g, ".")))
  const cantM = t.match(/(\d+(?:[.,]\d+)?)\s*(?:acci[oó]n(?:es)?|participaci[oó]n(?:es)?|t[ií]tulos?|unidades?|shares?|st[üu]ck|x\b)/i)
  const cantidad = cantM ? parseNum(cantM[1]) : null
  const bajo = t.toLowerCase()
  const pos = estado.posiciones.find(p => (p.nombre && bajo.includes(p.nombre.toLowerCase())) || (p.simbolo && new RegExp("\\b" + p.simbolo.replace(/[^A-Z0-9]/gi, "") + "\\b", "i").test(t)) || (p.isin && t.includes(p.isin)))
  let precio = null, importe = null
  if (/\ba\s+\d/.test(t) || /(precio|price|kurs)/i.test(t)) precio = dinero.length ? dinero[dinero.length - 1] : null
  if (cantidad && dinero.length && !precio) { const d = dinero[0]; precio = d / cantidad > 0 ? (d > 0 && dinero.length === 1 ? d / cantidad : dinero[dinero.length - 1]) : null }
  if (!cantidad && dinero.length) importe = dinero[0]
  return { tipo: venta ? "venta" : "compra", cantidad, precio, importe, pos, texto: t }
}

async function apuntarDesdeNotificacion(texto) {
  const estado = await cargarEstado()
  const t = String(texto || "").trim()
  const ya = (estado.movimientos || []).find(m => m.texto === t && Date.now() - m.fecha < 15 * 60e3)
  if (ya) return "Ya estaba apuntado."
  const l = leerNotificacion(t, estado)
  if (l && !l.pos && l.nombreTR && l.tipo === "compra" && l.cantidad && l.precio) { // compra de algo nuevo: lo crea
    estado.posiciones.push({ nombre: l.nombreTR, nombreTR: l.nombreTR, simbolo: "", isin: "", cantidad: l.cantidad, precioMedio: l.precio, precioManual: l.precio })
    estado.movimientos.unshift({ fecha: Date.now(), tipo: "compra", nombre: l.nombreTR, cantidad: l.cantidad, precio: l.precio, texto: t })
    estado.pendientes.push({ texto: "Nueva posición " + l.nombreTR + ": ponle su símbolo o ISIN en Editar para tener precio en directo.", fecha: Date.now() })
    guardarJSON(RUTA, estado)
    return `Nueva posición: ${num(l.cantidad, 4)} ${l.nombreTR} a ${eur(l.precio)}. Ponle el símbolo en la app.`
  }
  if (!l || !l.pos) {
    estado.pendientes.push({ texto: t, fecha: Date.now() })
    guardarJSON(RUTA, estado)
    return "No he sabido leerla del todo: la tienes en Pendientes dentro de la app."
  }
  const p = l.pos
  let precio = l.precio, cantidad = l.cantidad
  if (!precio || !cantidad) {
    try { const s = await seriePos(p, "1D"); if (!precio) precio = s && s.precio } catch (e) {}
    if (!cantidad && l.importe && precio) cantidad = l.importe / precio
  }
  if (!precio || !cantidad) {
    estado.pendientes.push({ texto: t, fecha: Date.now() })
    guardarJSON(RUTA, estado)
    return "Me falta el precio o la cantidad: la tienes en Pendientes."
  }
  if (l.tipo === "compra") {
    const nueva = p.cantidad + cantidad
    p.precioMedio = (p.cantidad * p.precioMedio + cantidad * precio) / nueva
    p.cantidad = +nueva.toFixed(6)
  } else {
    p.cantidad = +(p.cantidad - cantidad).toFixed(6)
    if (p.cantidad <= 0.000001) estado.posiciones = estado.posiciones.filter(x => x !== p)
  }
  estado.movimientos.unshift({ fecha: Date.now(), tipo: l.tipo, nombre: p.nombre, cantidad, precio, texto: t })
  estado.movimientos = estado.movimientos.slice(0, 200)
  guardarJSON(RUTA, estado)
  return `Apuntado: ${l.tipo} de ${num(cantidad, 4)} ${p.nombre} a ${eur(precio)}.`
}

// ================= WIDGET =================
const NEGRO = new Color("#000000"), BLANCO = new Color("#FFFFFF"), GRIS = new Color("#8E8E93"), GRIS2 = new Color("#1C1C1E")
const VERDE = new Color("#5AC85A"), ROJO = new Color("#FF453A")
const colorDe = n => (n == null || n >= 0 ? VERDE : ROJO)

function txt(st, s, font, color, lineas = 1) {
  const t = st.addText(s); t.font = font; t.textColor = color; t.lineLimit = lineas; t.minimumScaleFactor = 0.6
  return t
}
function minigrafica(valores, w, h, color, base) {
  const ctx = new DrawContext(); ctx.size = new Size(w, h); ctx.opaque = false; ctx.respectScreenScale = true
  const v = valores.filter(x => x != null)
  if (v.length < 2) { // sin histórico (fondos, precio manual…): línea plana gris
    ctx.setFillColor(new Color("#FFFFFF", 0.25))
    for (let x = 0; x < w; x += 4) ctx.fillRect(new Rect(x, h / 2, 1.5, 1))
    return ctx.getImage()
  }
  let min = Math.min(...v, base ?? Infinity), max = Math.max(...v, base ?? -Infinity)
  if (max === min) { max += 1; min -= 1 }
  const X = i => i / (v.length - 1) * (w - 2) + 1, Y = y => h - 2 - (y - min) / (max - min) * (h - 4)
  if (base != null) { // línea de referencia punteada
    ctx.setFillColor(new Color("#FFFFFF", 0.25))
    for (let x = 0; x < w; x += 4) ctx.fillRect(new Rect(x, Y(base), 1.5, 1))
  }
  const path = new Path(); path.move(new Point(X(0), Y(v[0])))
  v.forEach((y, i) => path.addLine(new Point(X(i), Y(y))))
  ctx.addPath(path); ctx.setStrokeColor(color); ctx.setLineWidth(1.6); ctx.strokePath()
  return ctx.getImage()
}

function cabeceraWidget(w, res, estado, grande) {
  const modoHoy = estado.modoPct === "hoy"
  const cambio = modoHoy ? res.hoy : res.gan, cambioPct = modoHoy ? res.hoyPct : res.ganPct
  const top = w.addStack(); top.centerAlignContent()
  txt(top, "Cartera", Font.boldSystemFont(grande ? 15 : 12), BLANCO)
  top.addSpacer()
  txt(top, (res.offline ? "sin conexión · " : "") + new Date(res.fecha).toTimeString().slice(0, 5), Font.regularSystemFont(10), GRIS)
  w.addSpacer(grande ? 4 : 2)
  const l = w.addStack(); l.bottomAlignContent(); l.spacing = 8
  txt(l, eur(res.total), Font.boldRoundedSystemFont(grande ? 28 : 20), BLANCO)
  if (grande) {
    const c = l.addStack(); c.layoutVertically()
    txt(c, flecha(cambio) + eur(Math.abs(cambio)) + "  " + pct(cambioPct), Font.semiboldSystemFont(12), colorDe(cambio))
    c.addSpacer(3)
  } else {
    w.addSpacer(1)
    txt(w, flecha(cambio) + pct(cambioPct) + (modoHoy ? " hoy" : ""), Font.semiboldSystemFont(11), colorDe(cambio))
  }
  if (grande) {
    w.addSpacer(2)
    const e = w.addStack(); e.centerAlignContent(); e.spacing = 6
    txt(e, (modoHoy ? "Hoy" : "Desde la compra") + (estado.efectivo ? "  ·  Efectivo " + eur(estado.efectivo) : ""), Font.regularSystemFont(11), GRIS)
    if (estado.efectivo && estado.interes) {
      const tag = e.addStack(); tag.backgroundColor = GRIS2; tag.cornerRadius = 5; tag.setPadding(1, 5, 1, 5)
      txt(tag, num(estado.interes, 1) + " %", Font.semiboldSystemFont(10), BLANCO)
    }
  }
}

function filaWidget(w, f, estado, ancho, compacta) {
  const modoHoy = estado.modoPct === "hoy"
  const p = modoHoy ? f.hoyPct : f.ganPct
  const s = w.addStack(); s.centerAlignContent(); s.spacing = 8
  s.url = URLScheme.forRunningScript() + "?ver=" + encodeURIComponent(f.simbolo || f.nombre)
  const iz = s.addStack(); iz.layoutVertically(); iz.size = new Size(compacta ? 0 : ancho * 0.36, 0)
  txt(iz, f.nombre, Font.semiboldSystemFont(compacta ? 12 : 13), BLANCO)
  if (!compacta) txt(iz, f.valor != null ? eur(f.valor) : "sin precio", Font.regularSystemFont(11), GRIS)
  if (!compacta) {
    s.addSpacer()
    const sv = f.serie && f.serie.c ? f.serie.c : []
    const base = modoHoy ? (f.serie && f.serie.previo) : f.precioMedio
    let im = null; try { im = minigrafica(sv, 64, 22, colorDe(p), base) } catch (e) {}
    if (im) { const img = s.addImage(im); img.imageSize = new Size(64, 22) } else s.addSpacer(64)
  }
  s.addSpacer()
  const de = s.addStack(); de.layoutVertically()
  const a = txt(de, f.precio != null ? eur(f.precio) : "–", Font.semiboldRoundedSystemFont(compacta ? 11 : 13), compacta ? GRIS : BLANCO); a.rightAlignText()
  const b = txt(de, flecha(p) + pct(p), Font.semiboldSystemFont(11), colorDe(p)); b.rightAlignText()
}

function crearWidget(res, estado, familia) {
  const w = new ListWidget()
  w.refreshAfterDate = new Date(Date.now() + REFRESCO_MIN * 60e3)
  w.url = URLScheme.forRunningScript()
  const modoHoy = estado.modoPct === "hoy"
  const cambio = modoHoy ? res.hoy : res.gan, cambioPct = modoHoy ? res.hoyPct : res.ganPct

  if (familia === "accessoryInline") { w.addText(eur(res.total, 0) + " " + flecha(cambio) + pct(cambioPct)); return w }
  if (familia === "accessoryCircular") {
    w.addAccessoryWidgetBackground = true
    txt(w, num(res.total / 1000, 2) + "k", Font.boldRoundedSystemFont(15), BLANCO).centerAlignText()
    txt(w, (cambio >= 0 ? "+" : "-") + num(Math.abs(cambioPct), 1) + "%", Font.semiboldSystemFont(10), BLANCO).centerAlignText()
    return w
  }
  if (familia === "accessoryRectangular") {
    txt(w, "Cartera", Font.semiboldSystemFont(11), BLANCO)
    txt(w, eur(res.total), Font.boldRoundedSystemFont(18), BLANCO)
    txt(w, flecha(cambio) + eur(Math.abs(cambio)) + " · " + pct(cambioPct), Font.regularSystemFont(11), BLANCO)
    return w
  }

  w.backgroundColor = NEGRO
  const filas = res.filas.slice().sort((a, b) => (b.valor || 0) - (a.valor || 0))
  if (familia === "small") {
    w.setPadding(12, 12, 12, 12)
    cabeceraWidget(w, res, estado, false)
    w.addSpacer(6)
    filas.slice(0, 4).forEach((f, i) => { filaWidget(w, f, estado, 140, true); if (i < 3) w.addSpacer(3) })
    w.addSpacer()
    return w
  }
  if (familia === "medium") { // mediano: todo compacto, una línea por inversión
    w.setPadding(12, 16, 12, 16)
    const modoHoy2 = estado.modoPct === "hoy"
    const top = w.addStack(); top.centerAlignContent(); top.spacing = 6
    txt(top, "Cartera", Font.boldSystemFont(12), BLANCO)
    if (estado.efectivo) txt(top, "· Efectivo " + eur(estado.efectivo, 0), Font.regularSystemFont(10), GRIS)
    if (estado.efectivo && estado.interes) { const tag = top.addStack(); tag.backgroundColor = GRIS2; tag.cornerRadius = 4; tag.setPadding(0, 4, 0, 4); txt(tag, num(estado.interes, 1) + " %", Font.semiboldSystemFont(9), BLANCO) }
    top.addSpacer()
    txt(top, (res.offline ? "sin conexión · " : "") + new Date(res.fecha).toTimeString().slice(0, 5), Font.regularSystemFont(10), GRIS)
    const l = w.addStack(); l.centerAlignContent(); l.spacing = 8
    txt(l, eur(res.total), Font.boldRoundedSystemFont(20), BLANCO)
    txt(l, flecha(cambio) + eur(Math.abs(cambio)) + "  " + pct(cambioPct) + (modoHoy2 ? " hoy" : ""), Font.semiboldSystemFont(11), colorDe(cambio))
    w.addSpacer(5)
    const n = Math.min(filas.length, 5)
    filas.slice(0, n).forEach((f, i) => {
      const pc = modoHoy2 ? f.hoyPct : f.ganPct
      const r = w.addStack(); r.centerAlignContent(); r.spacing = 4
      r.url = URLScheme.forRunningScript() + "?ver=" + encodeURIComponent(f.simbolo || f.nombre)
      const a = r.addStack(); a.size = new Size(88, 0); txt(a, f.nombre, Font.semiboldSystemFont(11), BLANCO); a.addSpacer()
      const b = r.addStack(); b.size = new Size(48, 0); b.addSpacer(); txt(b, f.valor != null ? eur(f.valor, 0) : "–", Font.regularSystemFont(11), GRIS)
      let im = null; try { im = minigrafica(f.serie && f.serie.c ? f.serie.c : [], 38, 14, colorDe(pc), modoHoy2 ? (f.serie && f.serie.previo) : f.precioMedio) } catch (e) {}
      if (im) { const img = r.addImage(im); img.imageSize = new Size(38, 14) }
      r.addSpacer()
      const pz = r.addStack(); pz.size = new Size(54, 0); pz.addSpacer(); txt(pz, f.precio != null ? eur(f.precio) : "–", Font.regularSystemFont(10), GRIS)
      const c = r.addStack(); c.size = new Size(54, 0); c.addSpacer(); txt(c, flecha(pc) + pct(pc), Font.semiboldSystemFont(11), colorDe(pc))
      if (i < n - 1) w.addSpacer(n > 4 ? 2 : 4)
    })
    w.addSpacer()
    return w
  }
  const grande = familia === "large" || familia === "extraLarge" || familia === "extraLargePortrait"
  w.setPadding(14, 16, 14, 16)
  cabeceraWidget(w, res, estado, true)
  w.addSpacer(grande ? 12 : 8)
  const max = grande ? 6 : 2
  filas.slice(0, max).forEach((f, i) => { filaWidget(w, f, estado, 320, false); if (i < Math.min(max, filas.length) - 1) w.addSpacer(grande ? 10 : 6) })
  if (grande && filas.length > max) { w.addSpacer(6); txt(w, "+" + (filas.length - max) + " más · toca para ver todo", Font.regularSystemFont(10), GRIS) }
  if (grande && (estado.pendientes || []).length) { w.addSpacer(4); txt(w, "⚠︎ " + estado.pendientes.length + " notificación(es) sin apuntar", Font.regularSystemFont(10), new Color("#FFD60A")) }
  w.addSpacer()
  return w
}

async function datosWidget(estado) {
  await resolverSimbolos(estado)
  const rango = estado.modoPct === "hoy" ? "1D" : "1M"
  const series = {}
  await Promise.all(estado.posiciones.map(async p => { series[p.simbolo || p.nombre] = await seriePos(p, rango) }))
  // para el % de hoy necesitamos el cierre anterior aunque el modo sea "compra"
  if (rango !== "1D") await Promise.all(estado.posiciones.map(async p => {
    const s1 = await seriePos(p, "1D"); const s = series[p.simbolo || p.nombre]
    if (s && s1) { s.previo = s1.previo; s.precio = s1.precio }
  }))
  const res = calcular(estado, series)
  if (!res.filas.some(f => f.valor != null)) throw new Error("sin precios")
  res.fecha = Date.now()
  const cache = { ...res, filas: res.filas.map(f => ({ ...f, serie: f.serie ? { c: f.serie.c.filter((_, i, a) => i % Math.ceil(a.length / 60) === 0), previo: f.serie.previo } : null })) }
  guardarJSON(RUTA_CACHE, cache)
  return res
}

// ================= APP (pantalla al tocar) =================
function compacta(s) {
  return s && { t: s.t, c: s.c, precio: s.precio, previo: s.previo, moneda: s.monedaOrig, meta: s.meta && { dayHigh: s.meta.regularMarketDayHigh, dayLow: s.meta.regularMarketDayLow, h52: s.meta.fiftyTwoWeekHigh, l52: s.meta.fiftyTwoWeekLow, vol: s.meta.regularMarketVolume, bolsa: s.meta.fullExchangeName || s.meta.exchangeName, nombre: s.meta.longName || s.meta.shortName, tipo: s.meta.instrumentType } }
}
// Carga todo de un valor cualquiera (para el buscador y favoritos)
async function datosSimbolo(sim) {
  const out = { simbolo: sim, rangos: {}, clave: null, noticias: [] }
  const t = Object.keys(RANGOS).map(r => seriePos({ simbolo: sim }, r).then(s => { out.rangos[r] = compacta(s) }))
  t.push(datosClave([sim]).then(d => { out.clave = d[sim] || null }))
  t.push(noticias(sim).then(n => { out.noticias = n }))
  await Promise.all(t.map(x => x.catch(() => {})))
  return out
}
async function buscar(q) {
  const j = await getJSON(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=12&newsCount=0&lang=es-ES&region=ES`)
  return ((j && j.quotes) || []).filter(x => x.symbol).map(x => ({ simbolo: x.symbol, nombre: x.longname || x.shortname || x.symbol, tipo: x.typeDisp || x.quoteType || "", bolsa: x.exchDisp || x.exchange || "" }))
}

async function datosApp(estado) {
  await resolverSimbolos(estado)
  const favs = (estado.favoritos || []).filter(f => f.simbolo)
  const simbolos = estado.posiciones.map(p => p.simboloRespaldo || p.simbolo).filter(Boolean).concat(favs.map(f => f.simbolo))
  const out = { rangos: {}, sp: {}, clave: {}, noticias: {}, fecha: Date.now() }
  const tareas = []
  for (const r of Object.keys(RANGOS)) {
    out.rangos[r] = {}
    for (const p of estado.posiciones.concat(favs)) tareas.push(seriePos(p, r).then(s => { out.rangos[r][p.simbolo || p.nombre] = compacta(s) }))
    tareas.push(serie("^GSPC", ...RANGOS[r]).then(s => { out.sp[r] = { t: s.t, c: s.c, previo: s.meta.chartPreviousClose } }).catch(() => {}))
  }
  tareas.push(datosClave(simbolos.concat(["EURUSD=X"])).then(d => { out.clave = d }))
  for (const s of simbolos) tareas.push(noticias(s).then(n => { out.noticias[s] = n }))
  await Promise.all(tareas.map(t => t.catch(() => {})))
  // datos clave a euros cuando vienen en otra moneda
  const fx = out.clave["EURUSD=X"] && out.clave["EURUSD=X"].regularMarketPrice
  out.fxUSD = fx || null
  return out
}

async function abrirApp(estado, ver) {
  let datos
  try { datos = await datosApp(estado) } catch (e) { datos = { error: String(e) } }
  const wv = new WebView()
  let guardado = false
  wv.shouldAllowRequest = req => {
    const u = req.url || ""
    if (u.startsWith("https://guardar.cartera/")) {
      try {
        const d = decodeURIComponent(u.split("d=")[1] || "")
        const nuevo = JSON.parse(d)
        Object.assign(estado, nuevo)
        guardarJSON(RUTA, estado); guardado = true
      } catch (e) {}
      return false
    }
    if (u.startsWith("https://buscar.cartera/")) {
      const q = decodeURIComponent(u.split("q=")[1] || "")
      buscar(q).then(r => wv.evaluateJavaScript(`recibirBusqueda(${JSON.stringify(r)})`)).catch(e => wv.evaluateJavaScript(`recibirBusqueda([])`))
      return false
    }
    if (u.startsWith("https://cargar.cartera/")) {
      const sim = decodeURIComponent(u.split("s=")[1] || "")
      datosSimbolo(sim).then(d => wv.evaluateJavaScript(`recibirSimbolo(${JSON.stringify(d)})`)).catch(() => {})
      return false
    }
    if (u.startsWith("https://abrir.cartera/")) { Safari.open(decodeURIComponent(u.split("u=")[1] || "")); return false }
    return true
  }
  await wv.loadHTML(construirHTML(estado, datos, ver))
  await wv.present(true)
  if (guardado) { /* el widget se refresca solo; al volver a la pantalla de inicio iOS lo recarga */ }
}

function construirHTML(estado, datos, ver) {
  const css = `
  :root{--bg:#000;--card:#111113;--card2:#1c1c1e;--t:#fff;--g:#8e8e93;--g2:#3a3a3c;--v:#5ac85a;--r:#ff453a;--a:#ffd60a}
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
  body{margin:0;background:var(--bg);color:var(--t);font:15px -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;padding:calc(env(safe-area-inset-top) + 12px) 20px 120px}
  h1{font-size:30px;margin:6px 0 2px;font-weight:700;letter-spacing:-.5px}
  h2{font-size:20px;margin:28px 0 10px;font-weight:700}
  .g{color:var(--g)} .v{color:var(--v)} .r{color:var(--r)}
  .big{font-size:36px;font-weight:700;letter-spacing:-1px;font-variant-numeric:tabular-nums}
  .row{display:flex;align-items:center;gap:10px}
  .sp{flex:1}
  .tabs{display:flex;gap:26px;margin:14px 0 4px;font-weight:700;color:var(--g2);font-size:16px}
  .tabs b{cursor:pointer}.tabs b.on{color:var(--t)}
  .chart{position:relative;height:220px;margin:6px -20px 0;touch-action:none}
  .chart svg{width:100%;height:100%;display:block}
  .tip{position:absolute;top:0;left:0;transform:translateX(-50%);font-size:12px;color:var(--g);white-space:nowrap;pointer-events:none}
  .chips{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
  .chip{background:var(--card2);border-radius:999px;padding:7px 12px;font-size:13px;font-weight:600;color:var(--g)}
  .chip.on{background:#fff;color:#000}
  .cards{display:flex;gap:10px;overflow-x:auto;margin:16px -20px 0;padding:0 20px}
  .card{background:var(--card);border-radius:18px;padding:14px 16px;min-width:150px}
  .card .g{font-size:14px;font-weight:600}.card .n{font-size:18px;font-weight:700;margin-top:4px}
  .item{display:flex;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid #161618;cursor:pointer}
  .logo{width:38px;height:38px;border-radius:50%;background:var(--card2);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;flex:none}
  .item .nm{font-weight:600}.item .sub{font-size:13px;color:var(--g)}
  .right{text-align:right;font-variant-numeric:tabular-nums}
  .kv{display:flex;justify-content:space-between;padding:11px 0;font-size:16px}.kv span:first-child{color:var(--g);font-weight:600}.kv span:last-child{font-weight:600}
  .tag{background:var(--card2);border-radius:6px;padding:2px 7px;font-size:12px;font-weight:700;margin-left:6px}
  .btn{display:block;width:100%;background:var(--card2);color:var(--t);border:0;border-radius:14px;padding:14px;font-size:16px;font-weight:600;margin-top:10px}
  .btn.p{background:var(--v);color:#000}.btn.d{color:var(--r)}
  input,select{width:100%;background:var(--card2);color:var(--t);border:0;border-radius:12px;padding:12px;font-size:16px;margin-top:6px}
  label{display:block;margin-top:12px;color:var(--g);font-size:13px;font-weight:600}
  .news a{color:var(--t);text-decoration:none}
  .back{color:var(--v);font-weight:600;font-size:16px;cursor:pointer}
  .seg{display:inline-flex;background:var(--card2);border-radius:10px;padding:2px}.seg b{padding:6px 10px;border-radius:8px;font-size:13px;color:var(--g);cursor:pointer}.seg b.on{background:#3a3a3c;color:#fff}
  .nota{font-size:12px;color:var(--g);margin-top:24px;line-height:1.4}
  .aviso{background:#2a2410;color:var(--a);border-radius:12px;padding:10px 12px;font-size:13px;margin-top:12px}
  `
  const boot = `window.ESTADO=${JSON.stringify(estado)};window.DATOS=${JSON.stringify(datos)};window.VER=${JSON.stringify(ver || null)};`
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,user-scalable=no"><style>${css}</style></head><body><div id="app"></div><script>${boot}(${appMain.toString()})()</script></body></html>`
}

// ---- Código que corre dentro de la pantalla (WebView) ----
function appMain() {
  const E = window.ESTADO, D = window.DATOS || {}
  const $ = s => document.querySelector(s)
  const num = (n, d = 2) => { if (n == null || isNaN(n)) return "–"; const s = Math.abs(n).toFixed(d).split("."); s[0] = s[0].replace(/\B(?=(\d{3})+(?!\d))/g, "."); return (n < 0 ? "-" : "") + s.join(",") }
  const eur = (n, d = 2) => num(n, d) + " €"
  const big = n => { if (n == null) return "–"; const a = Math.abs(n); return a >= 1e12 ? num(n / 1e12, 3) + "T" : a >= 1e9 ? num(n / 1e9, 2) + "B" : a >= 1e6 ? num(n / 1e6, 2) + " M" : num(n, 0) }
  const fl = n => n >= 0 ? "▲" : "▼"
  const cls = n => n == null || n >= 0 ? "v" : "r"
  const fecha = ms => new Date(ms).toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" })
  const fechaHora = (ms, r) => r === "1D" || r === "1S" ? new Date(ms).toLocaleString("es-ES", { weekday: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : fecha(ms)
  const key = p => p.simbolo || p.nombre
  const pr = (k, v) => String(k || "").startsWith("^") ? num(v) + " pts" : eur(v)
  const ini = n => n.split(/\s+/).slice(0, 2).map(w => w[0]).join("").toUpperCase()
  let resultados = null, buscando = false
  window.recibirBusqueda = r => { resultados = r; buscando = false; if (vista.tipo === "buscar") pintar() }
  window.recibirSimbolo = d => {
    for (const r of Object.keys(d.rangos)) { D.rangos[r] = D.rangos[r] || {}; D.rangos[r][d.simbolo] = d.rangos[r] }
    D.clave = D.clave || {}; if (d.clave) D.clave[d.simbolo] = d.clave
    D.noticias = D.noticias || {}; D.noticias[d.simbolo] = d.noticias
    if (vista.tipo === "det" && vista.k === d.simbolo) pintar()
  }
  const pedir = (tipo, v) => { location.href = "https://" + tipo + ".cartera/?" + (tipo === "buscar" ? "q=" : "s=") + encodeURIComponent(v) }
  const esFav = k => (E.favoritos || []).some(f => f.simbolo === k)
  let rango = "1D", vista = window.VER ? { tipo: "det", k: window.VER } : { tipo: "home" }, conSP = false

  function guardar() {
    const d = { notas: E.notas, favoritos: E.favoritos, modoPct: E.modoPct, efectivo: E.efectivo, interes: E.interes, posiciones: E.posiciones, alertas: E.alertas, pendientes: E.pendientes, alertasAvisadas: E.alertasAvisadas }
    location.href = "https://guardar.cartera/?d=" + encodeURIComponent(JSON.stringify(d))
  }
  const abrir = u => { location.href = "https://abrir.cartera/?u=" + encodeURIComponent(u) }

  function serieDe(k, r) { return D.rangos && D.rangos[r] && D.rangos[r][k] }
  function precioAhora(k) { const s = serieDe(k, "1D") || serieDe(k, "1M"); return s ? s.precio : null }
  function fila(p) {
    const precio = precioAhora(key(p)), s1 = serieDe(key(p), "1D")
    const valor = precio != null ? p.cantidad * precio : null, inv = p.cantidad * p.precioMedio
    const previo = s1 && s1.previo
    return { p, precio, valor, inv, gan: valor != null ? valor - inv : null, ganPct: valor != null && inv ? (valor / inv - 1) * 100 : null, hoy: valor != null && previo ? p.cantidad * (precio - previo) : null, hoyPct: precio != null && previo ? (precio / previo - 1) * 100 : null }
  }
  function cartera() {
    const fs = E.posiciones.map(fila), ok = fs.filter(f => f.valor != null)
    const total = ok.reduce((a, f) => a + f.valor, 0), inv = ok.reduce((a, f) => a + f.inv, 0), hoy = ok.reduce((a, f) => a + (f.hoy || 0), 0)
    return { fs, total, inv, gan: total - inv, ganPct: inv ? (total / inv - 1) * 100 : null, hoy, hoyPct: total - hoy ? hoy / (total - hoy) * 100 : null }
  }
  // Serie de la cartera (con las cantidades de ahora) en el rango elegido
  function serieCartera(r) {
    const ss = E.posiciones.map(p => ({ p, s: serieDe(key(p), r) })).filter(x => x.s && x.s.t && x.s.t.length)
    if (!ss.length) return null
    const ref = ss.reduce((a, b) => (b.s.t.length > a.s.t.length ? b : a)).s.t
    const valorEn = (s, t) => { let i = 0; while (i + 1 < s.t.length && s.t[i + 1] <= t) i++; return s.c[i] }
    const c = ref.map(t => ss.reduce((a, x) => a + x.p.cantidad * valorEn(x.s, t), 0))
    const previo = ss.reduce((a, x) => a + x.p.cantidad * (x.s.previo != null ? x.s.previo : x.s.c[0]), 0)
    return { t: ref, c, previo }
  }

  // ---------- Gráfico interactivo ----------
  function grafico(cont, s, opts) {
    if (!s || !s.c || s.c.length < 2) { cont.innerHTML = '<div class="g" style="padding:80px 20px">Sin gráfico para este rango</div>'; return }
    const W = cont.clientWidth || 390, H = 220, pad = 16
    const base = opts.base != null ? opts.base : s.c[0]
    const sp = opts.sp
    let lines = [s.c.map(v => (v / base - 1) * 100)]
    let spPct = null
    if (sp && sp.c && sp.c.length > 1) {
      const vEn = t => { let i = 0; while (i + 1 < sp.t.length && sp.t[i + 1] <= t) i++; return sp.c[i] }
      const b = r => r === "1D" && sp.previo ? sp.previo : vEn(s.t[0])
      spPct = s.t.map(t => (vEn(t) / b(opts.r) - 1) * 100)
    }
    const all = lines[0].concat(spPct || [], [0])
    let min = Math.min(...all), max = Math.max(...all); if (max === min) { max += 1; min -= 1 }
    const X = i => i / (s.c.length - 1) * W, Y = v => pad + (1 - (v - min) / (max - min)) * (H - 2 * pad)
    const path = arr => arr.map((v, i) => (i ? "L" : "M") + X(i).toFixed(1) + " " + Y(v).toFixed(1)).join("")
    const up = s.c[s.c.length - 1] >= base
    const col = opts.blanco ? "#fff" : (up ? "#5ac85a" : "#ff453a")
    cont.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" stroke="#3a3a3c" stroke-width="1.5" stroke-dasharray="2 5"/>
      ${spPct ? `<path d="${path(spPct)}" fill="none" stroke="#8e8e93" stroke-width="1.5" stroke-dasharray="4 3"/>` : ""}
      <defs><linearGradient id="gr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".28"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
      <path d="${path(lines[0])}L${W} ${H}L0 ${H}Z" fill="url(#gr)"/>
      <path d="${path(lines[0])}" fill="none" stroke="${col}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>
      <text x="${Math.max(28, Math.min(W - 28, X(lines[0].indexOf(Math.max(...lines[0])))))}" y="${Y(Math.max(...lines[0])) - 6}" fill="#8e8e93" font-size="11" text-anchor="middle">${num(s.c[lines[0].indexOf(Math.max(...lines[0]))])}</text>
      <text x="${Math.max(28, Math.min(W - 28, X(lines[0].indexOf(Math.min(...lines[0])))))}" y="${Y(Math.min(...lines[0])) + 15}" fill="#8e8e93" font-size="11" text-anchor="middle">${num(s.c[lines[0].indexOf(Math.min(...lines[0]))])}</text>
      <line id="cur" x1="0" x2="0" y1="0" y2="${H}" stroke="#fff" stroke-width="1" opacity="0"/>
      <circle id="dot" r="5" fill="${col}" opacity="0"/></svg><div class="tip" id="tip"></div>`
    const svg = cont.querySelector("svg"), cur = cont.querySelector("#cur"), dot = cont.querySelector("#dot"), tip = cont.querySelector("#tip")
    const mover = e => {
      const r = svg.getBoundingClientRect(), x = ((e.touches ? e.touches[0].clientX : e.clientX) - r.left) / r.width * W
      const i = Math.max(0, Math.min(s.c.length - 1, Math.round(x / W * (s.c.length - 1))))
      cur.setAttribute("x1", X(i)); cur.setAttribute("x2", X(i)); cur.setAttribute("opacity", .5)
      dot.setAttribute("cx", X(i)); dot.setAttribute("cy", Y(lines[0][i])); dot.setAttribute("opacity", 1)
      tip.style.left = Math.max(60, Math.min(W - 60, X(i) / W * r.width)) + "px"
      tip.textContent = fechaHora(s.t[i], opts.r) + (spPct ? " · S&P " + (spPct[i] >= 0 ? "+" : "") + num(spPct[i]) + " %" : "")
      opts.onMove && opts.onMove(s.c[i], s.c[i] - base, lines[0][i])
    }
    const fin = () => { cur.setAttribute("opacity", 0); dot.setAttribute("opacity", 0); tip.textContent = ""; opts.onMove && opts.onMove(null) }
    svg.addEventListener("touchstart", mover, { passive: true }); svg.addEventListener("touchmove", mover, { passive: true }); svg.addEventListener("touchend", fin)
    svg.addEventListener("mousemove", mover); svg.addEventListener("mouseleave", fin)
  }
  const tabs = () => `<div class="tabs">${["1D", "1S", "1M", "1A", "Máx"].map(r => `<b class="${r === rango ? "on" : ""}" data-r="${r}">${r}</b>`).join("")}</div>`
  function enlazarTabs() { document.querySelectorAll(".tabs b").forEach(b => b.onclick = () => { rango = b.dataset.r; pintar() }) }
  function mini(k) {
    const s = serieDe(k, E.modoPct === "hoy" ? "1D" : "1M"); if (!s || !s.c || s.c.length < 2) return ""
    const W = 60, H = 24, v = s.c, mn = Math.min(...v), mx = Math.max(...v) || 1, base = E.modoPct === "hoy" ? (s.previo || v[0]) : v[0]
    const up = v[v.length - 1] >= base
    const d = v.map((y, i) => (i ? "L" : "M") + (i / (v.length - 1) * W).toFixed(1) + " " + (H - 2 - (y - mn) / ((mx - mn) || 1) * (H - 4)).toFixed(1)).join("")
    return `<svg width="${W}" height="${H}"><path d="${d}" fill="none" stroke="${up ? "#5ac85a" : "#ff453a"}" stroke-width="1.6"/></svg>`
  }

  // ---------- Pantalla principal ----------
  function home() {
    const c = cartera(), modoHoy = E.modoPct === "hoy"
    const sc = serieCartera(rango)
    const cambio = rango === "1D" ? c.hoy : (sc ? sc.c[sc.c.length - 1] - (rango === "Máx" ? c.inv : sc.c[0]) : null)
    const proximos = []
    for (const p of E.posiciones) { const q = D.clave && (D.clave[p.simboloRespaldo] || D.clave[p.simbolo]); if (!q) continue
      if (q.earningsTimestamp && q.earningsTimestamp * 1000 > Date.now() - 864e5) proximos.push({ t: q.earningsTimestamp * 1000, txt: "Resultados de " + p.nombre })
      if (q.dividendDate && q.dividendDate * 1000 > Date.now() - 864e5) proximos.push({ t: q.dividendDate * 1000, txt: "Pago de dividendo de " + p.nombre }) }
    proximos.sort((a, b) => a.t - b.t)
    const fs = c.fs.slice().sort((a, b) => (b.valor || 0) - (a.valor || 0))
    return `
      <div class="row"><h1>Cartera</h1><div class="sp"></div><div class="seg"><b class="${modoHoy ? "on" : ""}" id="mHoy">Hoy</b><b class="${!modoHoy ? "on" : ""}" id="mCompra">Desde compra</b></div></div>
      <div id="bus" style="background:#1c1c1e;border-radius:12px;padding:11px 14px;color:#8e8e93;margin:8px 0 14px;cursor:pointer">🔍 Buscar acciones, ETF, cripto, índices…</div>
      <div class="g" style="font-weight:600">Cuenta de valores</div>
      <div class="row" style="align-items:baseline;gap:12px"><span class="big" id="vtotal">${eur(c.total)}</span>
        <span id="vcambio" class="${cls(modoHoy ? c.hoy : c.gan)}" style="font-weight:700">${fl(modoHoy ? c.hoy : c.gan)} ${eur(Math.abs(modoHoy ? c.hoy : c.gan))} · ${num(Math.abs(modoHoy ? c.hoyPct : c.ganPct))} %</span></div>
      ${tabs()}
      <div class="chart" id="ch"></div>
      <div class="chips"><span class="chip ${conSP ? "on" : ""}" id="sp">Comparar con S&amp;P 500</span></div>
      <div class="cards">
        <div class="card" id="cEf"><div class="g">Efectivo <span class="tag">${num(E.interes || 0, 1)} %</span></div><div class="n">${eur(E.efectivo || 0)}</div></div>
        <div class="card"><div class="g">Invertido</div><div class="n">${eur(c.inv)}</div></div>
        <div class="card"><div class="g">Desde compra</div><div class="n ${cls(c.gan)}">${fl(c.gan)} ${num(Math.abs(c.ganPct))} %</div></div>
        <div class="card"><div class="g">Total con efectivo</div><div class="n">${eur(c.total + (E.efectivo || 0))}</div></div>
      </div>
      ${(E.pendientes || []).length ? `<div class="aviso" id="pend">⚠︎ ${E.pendientes.length} notificación(es) de TR sin apuntar. Toca para revisarlas.</div>` : ""}
      <div class="row"><h2>Inversiones</h2><div class="sp"></div><span class="g" style="margin-top:18px">${modoHoy ? "Hoy" : "Desde la compra"}</span></div>
      ${fs.map(f => { const v = modoHoy ? f.hoyPct : f.ganPct; return `
        <div class="item" data-k="${key(f.p)}"><div class="logo">${ini(f.p.nombre)}</div>
          <div><div class="nm">${f.p.nombre}</div><div class="sub">${num(f.p.cantidad, f.p.cantidad % 1 ? 4 : 0)} · ${f.valor != null ? eur(f.valor) : "sin precio"}</div></div>
          <div class="sp"></div>${mini(key(f.p))}
          <div class="right" style="min-width:86px"><div class="g" style="font-size:13px">${f.precio != null ? eur(f.precio) : "–"}</div><div class="${cls(v)}" style="font-weight:700">${fl(v)} ${num(Math.abs(v))} %</div></div></div>` }).join("")}
      <button class="btn" id="add">＋ Añadir posición</button>
      <h2>Favoritos</h2>
      ${(E.favoritos || []).length ? E.favoritos.map(fv => { const s1 = serieDe(fv.simbolo, "1D"); const pc = s1 && s1.previo ? (s1.precio / s1.previo - 1) * 100 : null; return `
        <div class="item" data-k="${fv.simbolo}"><div class="logo">${ini(fv.nombre)}</div><div><div class="nm">${fv.nombre}</div><div class="sub">${fv.simbolo}</div></div>
          <div class="sp"></div>${mini(fv.simbolo)}<div class="right" style="min-width:86px"><div class="g" style="font-size:13px">${s1 ? pr(fv.simbolo, s1.precio) : "–"}</div><div class="${cls(pc)}" style="font-weight:700">${pc != null ? fl(pc) + " " + num(Math.abs(pc)) + " %" : "–"}</div></div></div>` }).join("") : `<div class="g">Busca cualquier valor y márcalo con ☆ para seguirlo aquí.</div>`}
      ${proximos.length ? `<h2>Próximas fechas</h2>` + proximos.map(x => `<div class="kv"><span>${x.txt}</span><span>${fecha(x.t)}</span></div>`).join("") : ""}
      <h2>Alertas</h2>
      ${(E.alertas || []).length ? E.alertas.map(a => `<div class="kv"><span>${nombreDe(a.simbolo)}</span><span>${textoAlerta(a)} <b class="r" data-del="${a.id}" style="margin-left:8px">✕</b></span></div>`).join("") : `<div class="g">Aún no tienes. Entra en una acción para crear una.</div>`}
      <div class="nota">Precios de Yahoo Finance (pueden ir con algo de retraso y diferir un poco de Trade Republic; las acciones de EE. UU. se pasan a € con el cambio del momento). Gráfico de cartera calculado con tus cantidades actuales. Actualizado ${new Date(D.fecha || Date.now()).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}. Uso educativo, no es asesoramiento financiero.</div>`
  }
  const nombreDe = k => { const p = E.posiciones.find(p => key(p) === k); return p ? p.nombre : k }
  const textoAlerta = a => ({ hoy_baja: "baja más de " + num(a.valor, 1) + " % en el día", hoy_sube: "sube más de " + num(a.valor, 1) + " % en el día", precio_bajo: "precio por debajo de " + eur(a.valor), precio_sobre: "precio por encima de " + eur(a.valor) })[a.tipo]

  function enlazarHome() {
    const c = cartera(), sc = serieCartera(rango)
    const base = rango === "1D" ? (sc && sc.previo) : (sc && sc.c[0])
    grafico($("#ch"), sc, { base, r: rango, blanco: true, sp: conSP && D.sp && D.sp[rango], onMove: (v, d, p) => {
      if (v == null) { pintar(false); return }
      $("#vtotal").textContent = eur(v); $("#vcambio").className = cls(d); $("#vcambio").textContent = `${fl(d)} ${eur(Math.abs(d))} · ${num(Math.abs(p))} %` } })
    enlazarTabs()
    $("#mHoy").onclick = () => { E.modoPct = "hoy"; guardar(); pintar() }
    $("#mCompra").onclick = () => { E.modoPct = "compra"; guardar(); pintar() }
    $("#sp").onclick = () => { conSP = !conSP; pintar() }
    document.querySelectorAll(".item").forEach(el => el.onclick = () => { vista = { tipo: "det", k: el.dataset.k }; pintar(); scrollTo(0, 0) })
    document.querySelectorAll("[data-del]").forEach(el => el.onclick = () => { E.alertas = E.alertas.filter(a => a.id !== el.dataset.del); guardar(); pintar() })
    $("#bus").onclick = () => { vista = { tipo: "buscar" }; pintar(); scrollTo(0, 0); setTimeout(() => $("#q") && $("#q").focus(), 50) }
    $("#add").onclick = () => { vista = { tipo: "editar", k: null }; pintar(); scrollTo(0, 0) }
    $("#cEf").onclick = () => { vista = { tipo: "efectivo" }; pintar() }
    if ($("#pend")) $("#pend").onclick = () => { vista = { tipo: "pend" }; pintar() }
  }

  // ---------- Detalle de una acción ----------
  function detalle(k) {
    const pos = E.posiciones.find(x => key(x) === k)
    const s1 = serieDe(k, "1D") || serieDe(k, "1M")
    if (!pos && !s1) { if (!vista.pedido) { vista.pedido = true; pedir("cargar", k) } return `<div class="back" id="volver">‹ Volver</div><h1>${vista.nombre || k}</h1><div class="g" style="padding:40px 0">Cargando…</div>` }
    const p = pos || { nombre: (E.favoritos || []).concat([]).find(x => x.simbolo === k)?.nombre || vista.nombre || (s1.meta && s1.meta.nombre) || k, simbolo: k, cantidad: 0, precioMedio: 0 }
    const f = fila(p), s = serieDe(k, rango), q = (D.clave && (D.clave[p.simboloRespaldo] || D.clave[p.simbolo])) || {}, m = (serieDe(k, "1D") || {}).meta || {}
    const fx = q.currency && q.currency !== "EUR" && D.fxUSD && q.currency === "USD" ? D.fxUSD : 1
    const base = rango === "1D" ? (s && s.previo) : (s && s.c[0])
    const ult = s && s.c[s.c.length - 1], dif = ult != null && base ? ult - base : null, difPct = dif != null ? dif / base * 100 : null
    const news = (D.noticias && (D.noticias[p.simboloRespaldo] || D.noticias[p.simbolo])) || []
    const enEur = v => v == null ? null : v / fx
    return `
      <div class="back" id="volver">‹ ${vista.desde === "buscar" ? "Buscar" : "Cartera"}</div>
      <div class="row" style="margin-top:14px"><div class="logo" style="width:44px;height:44px">${ini(p.nombre)}</div><div class="sp"></div><span class="g">${p.simbolo || p.isin || ""}</span><b id="fav" style="font-size:26px;margin-left:12px;color:${esFav(k) ? "#ffd60a" : "#8e8e93"};cursor:pointer">${esFav(k) ? "★" : "☆"}</b></div>
      <div class="g" style="font-weight:700;margin-top:12px">${p.nombre}</div>
      <div class="row" style="align-items:baseline;gap:12px"><span class="big" id="vprecio">${pr(k, ult != null ? ult : f.precio)}</span>
        <span id="vcambio" class="${cls(dif)}" style="font-weight:700">${dif != null ? fl(dif) + " " + eur(Math.abs(dif)) + " · " + num(Math.abs(difPct)) + " %" : ""}</span></div>
      ${tabs()}
      <div class="chart" id="ch"></div>
      <div class="chips"><span class="chip ${conSP ? "on" : ""}" id="sp">Comparar con S&amp;P 500</span></div>
      ${pos ? `<div class="cards">
        <div class="card"><div class="g">Posición</div><div class="n">${f.valor != null ? eur(f.valor) : "–"}</div></div>
        <div class="card"><div class="g">Rendimiento</div><div class="n ${cls(f.ganPct)}">${fl(f.ganPct)} ${num(Math.abs(f.ganPct))} %</div></div>
        <div class="card"><div class="g">Hoy</div><div class="n ${cls(f.hoy)}">${f.hoy != null ? fl(f.hoy) + " " + eur(Math.abs(f.hoy)) : "–"}</div></div>
      </div>
      <h2>Posición</h2>
      <div class="kv"><span>Total</span><span>${eur(f.valor)}</span></div>
      <div class="kv"><span>Acciones</span><span>${num(p.cantidad, p.cantidad % 1 ? 4 : 0)}</span></div>
      <div class="kv"><span>Precio medio de compra</span><span>${eur(p.precioMedio)}</span></div>
      <div class="kv"><span>Ganancia / pérdida</span><span class="${cls(f.gan)}">${f.gan != null ? (f.gan >= 0 ? "+" : "-") + eur(Math.abs(f.gan)) : "–"}</span></div>` : `<div class="g" style="margin-top:12px">No lo tienes en cartera. ${m.tipo ? ({ EQUITY: "Acción", ETF: "ETF", MUTUALFUND: "Fondo", CRYPTOCURRENCY: "Cripto", INDEX: "Índice", CURRENCY: "Divisa", FUTURE: "Futuro" }[m.tipo] || m.tipo) + " · " : ""}${m.bolsa || ""}</div>`}
      <h2>Datos clave</h2>
      ${q.marketCap ? `<div class="kv"><span>Valor de la empresa</span><span>${big(enEur(q.marketCap))} €</span></div>` : ""}
      ${q.trailingPE ? `<div class="kv"><span>Precio-beneficio</span><span>${num(q.trailingPE)}×</span></div>` : ""}
      ${q.epsTrailingTwelveMonths ? `<div class="kv"><span>Ganancias por acción</span><span>${eur(enEur(q.epsTrailingTwelveMonths))}</span></div>` : ""}
      ${q.dividendYield != null || q.trailingAnnualDividendYield != null ? `<div class="kv"><span>Rentabilidad por dividendo</span><span>${num(q.dividendYield != null ? q.dividendYield : q.trailingAnnualDividendYield * 100)} %</span></div>` : ""}
      ${m.dayLow ? `<div class="kv"><span>Rango del día</span><span>${num(enEur(m.dayLow))} – ${num(enEur(m.dayHigh))} €</span></div>` : ""}
      ${m.l52 ? `<div class="kv"><span>52 semanas</span><span>${num(enEur(m.l52))} – ${num(enEur(m.h52))} €</span></div>` : ""}
      ${m.vol ? `<div class="kv"><span>Volumen hoy</span><span>${big(m.vol)}</span></div>` : ""}
      ${q.earningsTimestamp ? `<div class="kv"><span>Próximos resultados</span><span>${fecha(q.earningsTimestamp * 1000)}</span></div>` : ""}
      ${q.dividendDate ? `<div class="kv"><span>Fecha de dividendo</span><span>${fecha(q.dividendDate * 1000)}</span></div>` : ""}
      ${!q.marketCap && !m.dayLow ? `<div class="g">Sin datos clave para este valor (los fondos solo tienen precio diario).</div>` : ""}
      <h2>Libro de órdenes</h2>
      ${q.bid && q.ask ? `<div class="card"><div class="nm" style="font-weight:700">${m.bolsa || "Bolsa"}</div><div class="g" style="margin-top:4px">Bid: ${eur(enEur(q.bid))} · Ask: ${eur(enEur(q.ask))}</div></div>` : `<div class="g">Bid/ask solo disponible con la bolsa abierta.</div>`}
      <div class="nota" style="margin-top:8px">El "Mejor Precio" de Trade Republic no es público; esto es el de ${m.bolsa || "la bolsa principal"}, pasado a €.</div>
      <h2>Alertas de precio</h2>
      ${(E.alertas || []).filter(a => a.simbolo === k).map(a => `<div class="kv"><span>${textoAlerta(a)}</span><b class="r" data-del="${a.id}">✕</b></div>`).join("")}
      <div class="row" style="gap:8px;margin-top:6px"><select id="aTipo" style="flex:2"><option value="hoy_baja">Baja en el día más de %</option><option value="hoy_sube">Sube en el día más de %</option><option value="precio_bajo">Precio por debajo de €</option><option value="precio_sobre">Precio por encima de €</option></select>
        <input id="aVal" inputmode="decimal" placeholder="5" style="flex:1"></div>
      <button class="btn" id="aAdd">Crear alerta</button>
      ${news.length ? `<h2>Noticias</h2>` + news.map(n => `<div class="item news" data-u="${encodeURIComponent(n.url)}"><div><div class="nm">${n.titulo}</div><div class="sub">${n.fuente || ""} · ${fecha(n.fecha)}</div></div></div>`).join("") : ""}
      <h2>Mis notas</h2>
      <textarea id="nota" rows="4" placeholder="Por qué lo compraste, a qué precio venderías, ideas…" style="width:100%;background:#1c1c1e;color:#fff;border:0;border-radius:12px;padding:12px;font:15px -apple-system,system-ui">${((E.notas || {})[k] || "").replace(/</g, "&lt;")}</textarea>
      <button class="btn" id="notaG">Guardar nota</button>
      <button class="btn ${pos ? "" : "p"}" id="edit" style="margin-top:28px">${pos ? "Editar posición" : "＋ Añadir a mi cartera"}</button>
      <div class="nota">Uso educativo, no es asesoramiento financiero.</div>`
  }
  function enlazarDetalle(k) {
    const pos = E.posiciones.find(x => key(x) === k)
    if (!$("#ch")) { $("#volver").onclick = () => { vista = { tipo: vista.desde || "home" }; pintar() }; return }
    const s = serieDe(k, rango), base = rango === "1D" ? (s && s.previo) : (s && s.c[0])
    grafico($("#ch"), s, { base, r: rango, sp: conSP && D.sp && D.sp[rango], onMove: (v, d, pc) => {
      if (v == null) { pintar(false); return }
      $("#vprecio").textContent = pr(k, v); $("#vcambio").className = cls(d); $("#vcambio").textContent = `${fl(d)} ${eur(Math.abs(d))} · ${num(Math.abs(pc))} %` } })
    enlazarTabs()
    $("#volver").onclick = () => { vista = { tipo: vista.desde || "home" }; pintar(); scrollTo(0, 0) }
    $("#sp").onclick = () => { conSP = !conSP; pintar() }
    $("#notaG").onclick = () => { E.notas = E.notas || {}; const v = $("#nota").value.trim(); if (v) E.notas[k] = v; else delete E.notas[k]; guardar(); $("#notaG").textContent = "Guardada ✓" }
    $("#fav").onclick = () => { const s1 = serieDe(k, "1D") || {}; if (esFav(k)) E.favoritos = E.favoritos.filter(x => x.simbolo !== k)
      else E.favoritos = (E.favoritos || []).concat([{ simbolo: k, nombre: vista.nombre || (s1.meta && s1.meta.nombre) || k }]); guardar(); pintar() }
    $("#edit").onclick = () => { vista = pos ? { tipo: "editar", k } : { tipo: "editar", k: null, nuevo: { nombre: vista.nombre || k, simbolo: k } }; pintar(); scrollTo(0, 0) }
    $("#aAdd").onclick = () => { const v = parseFloat($("#aVal").value.replace(",", ".")); if (isNaN(v)) return
      E.alertas = (E.alertas || []).concat([{ id: "a" + Date.now(), simbolo: k, tipo: $("#aTipo").value, valor: v }]); guardar(); pintar() }
    document.querySelectorAll("[data-del]").forEach(el => el.onclick = () => { E.alertas = E.alertas.filter(a => a.id !== el.dataset.del); guardar(); pintar() })
    document.querySelectorAll("[data-u]").forEach(el => el.onclick = () => abrir(decodeURIComponent(el.dataset.u)))
  }

  // ---------- Editar / añadir ----------
  function editar(k) {
    const p = k ? E.posiciones.find(x => key(x) === k) : { nombre: "", simbolo: "", isin: "", cantidad: "", precioMedio: "", ...(vista.nuevo || {}) }
    return `<div class="back" id="volver">‹ Volver</div><h1>${k ? "Editar " + p.nombre : "Nueva posición"}</h1>
      <label>Nombre</label><input id="eN" value="${p.nombre || ""}">
      <label>Nombre en Trade Republic (para leer las notificaciones)</label><input id="eT" value="${p.nombreTR || ""}">
      <label>Símbolo de Yahoo (ej. NVDA) — vacío si pones ISIN</label><input id="eS" value="${p.simbolo || ""}" autocapitalize="characters">
      <label>ISIN (opcional, para fondos)</label><input id="eI" value="${p.isin || ""}" autocapitalize="characters">
      <label>Cantidad</label><input id="eC" inputmode="decimal" value="${p.cantidad !== "" ? String(p.cantidad).replace(".", ",") : ""}">
      <label>Precio medio de compra (€)</label><input id="eP" inputmode="decimal" value="${p.precioMedio !== "" ? String(p.precioMedio).replace(".", ",") : ""}">
      <label>Precio manual (€) — solo si no hay cotización</label><input id="eM" inputmode="decimal" value="${p.precioManual != null ? String(p.precioManual).replace(".", ",") : ""}">
      <button class="btn p" id="eG">Guardar</button>
      ${k ? `<button class="btn d" id="eB">Borrar posición</button>` : ""}
      <div class="nota">Los cambios de símbolo se notan al volver a abrir la cartera.</div>`
  }
  function enlazarEditar(k) {
    const n = v => { v = String(v).trim(); if (!v) return null; return parseFloat(v.replace(/\./g, "").replace(",", ".")) }
    $("#volver").onclick = () => { vista = k ? { tipo: "det", k } : { tipo: "home" }; pintar() }
    $("#eG").onclick = () => {
      const d = { nombre: $("#eN").value.trim(), nombreTR: $("#eT").value.trim(), simbolo: $("#eS").value.trim().toUpperCase(), isin: $("#eI").value.trim().toUpperCase(), cantidad: n($("#eC").value) || 0, precioMedio: n($("#eP").value) || 0, precioManual: n($("#eM").value) }
      if (!d.nombre) d.nombre = d.simbolo || d.isin
      if (k) Object.assign(E.posiciones.find(x => key(x) === k), d); else E.posiciones.push(d)
      guardar(); vista = { tipo: "home" }; pintar()
    }
    if ($("#eB")) $("#eB").onclick = () => { E.posiciones = E.posiciones.filter(x => key(x) !== k); guardar(); vista = { tipo: "home" }; pintar() }
  }
  function efectivo() {
    return `<div class="back" id="volver">‹ Cartera</div><h1>Efectivo</h1>
      <label>Efectivo en Trade Republic (€)</label><input id="fE" inputmode="decimal" value="${String(E.efectivo || 0).replace(".", ",")}">
      <label>Interés anual (%)</label><input id="fI" inputmode="decimal" value="${String(E.interes || 0).replace(".", ",")}">
      <div class="kv" style="margin-top:14px"><span>Interés aprox. al año</span><span>${eur((E.efectivo || 0) * (E.interes || 0) / 100)}</span></div>
      <button class="btn p" id="fG">Guardar</button>`
  }
  function pendientes() {
    return `<div class="back" id="volver">‹ Cartera</div><h1>Sin apuntar</h1><div class="g">Notificaciones de TR que no supe leer. Apúntalas a mano en la posición y bórralas.</div>
      ${(E.pendientes || []).map((x, i) => `<div class="card" style="margin-top:10px"><div>${x.texto}</div><div class="g" style="font-size:12px;margin-top:6px">${fecha(x.fecha)} · <b class="r" data-i="${i}">Borrar</b></div></div>`).join("")}`
  }

  function vBuscar() {
    return `<div class="back" id="volver">‹ Cartera</div><h1>Buscar</h1>
      <form id="fq"><input id="q" placeholder="Nombre, símbolo o ISIN (Apple, SAN.MC, bitcoin, oro…)" value="${vista.q || ""}" autocomplete="off"></form>
      <div class="chips">${["Apple", "Inditex", "Bitcoin", "Oro", "MSCI World", "IBEX 35", "Tesla"].map(x => `<span class="chip" data-q="${x}">${x}</span>`).join("")}</div>
      ${buscando ? `<div class="g" style="padding:20px 0">Buscando…</div>` : ""}
      ${(resultados || []).map(r => `<div class="item" data-s="${r.simbolo}" data-n="${r.nombre.replace(/"/g, "")}"><div class="logo">${ini(r.nombre)}</div><div><div class="nm">${r.nombre}</div><div class="sub">${r.simbolo} · ${r.tipo} · ${r.bolsa}</div></div><div class="sp"></div><b style="color:${esFav(r.simbolo) ? "#ffd60a" : "#3a3a3c"}">★</b></div>`).join("")}
      ${resultados && !resultados.length && !buscando ? `<div class="g" style="padding:20px 0">Sin resultados.</div>` : ""}
      <div class="nota">Cualquier mercado que tenga Yahoo Finance: bolsas de todo el mundo, ETF, fondos, cripto, índices, divisas y materias primas.</div>`
  }
  function enlazarBuscar() {
    const go = q => { if (!q) return; vista.q = q; resultados = null; buscando = true; pintar(); pedir("buscar", q) }
    $("#volver").onclick = () => { vista = { tipo: "home" }; pintar() }
    $("#fq").onsubmit = e => { e.preventDefault(); $("#q").blur(); go($("#q").value.trim()) }
    document.querySelectorAll("[data-q]").forEach(el => el.onclick = () => go(el.dataset.q))
    document.querySelectorAll("[data-s]").forEach(el => el.onclick = () => { vista = { tipo: "det", k: el.dataset.s, nombre: el.dataset.n, desde: "buscar", q: vista.q }; pintar(); scrollTo(0, 0) })
  }

  function pintar(rehacer = true) {
    const app = $("#app")
    if (vista.tipo === "home") { app.innerHTML = home(); enlazarHome() }
    else if (vista.tipo === "det") { app.innerHTML = detalle(vista.k); enlazarDetalle(vista.k) }
    else if (vista.tipo === "buscar") { app.innerHTML = vBuscar(); enlazarBuscar() }
    else if (vista.tipo === "editar") { app.innerHTML = editar(vista.k); enlazarEditar(vista.k) }
    else if (vista.tipo === "efectivo") { app.innerHTML = efectivo(); $("#volver").onclick = () => { vista = { tipo: "home" }; pintar() }
      $("#fG").onclick = () => { E.efectivo = parseFloat($("#fE").value.replace(/\./g, "").replace(",", ".")) || 0; E.interes = parseFloat($("#fI").value.replace(",", ".")) || 0; guardar(); vista = { tipo: "home" }; pintar() } }
    else if (vista.tipo === "pend") { app.innerHTML = pendientes(); $("#volver").onclick = () => { vista = { tipo: "home" }; pintar() }
      document.querySelectorAll("[data-i]").forEach(el => el.onclick = () => { E.pendientes.splice(+el.dataset.i, 1); guardar(); pintar() }) }
  }
  if (D.error) document.body.insertAdjacentHTML("afterbegin", `<div class="aviso">No pude cargar precios: ${D.error}</div>`)
  pintar()
}

// ================= Auto-actualización =================
async function autoActualizar() {
  try {
    const url = (Keychain.contains("cartera_url") && Keychain.get("cartera_url")) || URL_ACTUALIZAR
    if (!url) return
    const marca = fm.joinPath(DIR, "cartera-actualizado.txt")
    const ultima = fm.fileExists(marca) ? Number(fm.readString(marca)) : 0
    if (Date.now() - ultima < 3 * 3600e3) return
    fm.writeString(marca, String(Date.now()))
    const r = new Request(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now())
    if (Keychain.contains("cartera_token")) r.headers = { Authorization: "Bearer " + Keychain.get("cartera_token"), Accept: "application/vnd.github.raw" }
    r.timeoutInterval = 15
    const codigo = await r.loadString()
    const m = codigo.match(/const VERSION = "([^"]+)"/)
    if (!m || m[1] === VERSION || !codigo.includes("Mi Cartera v2")) return
    fm.writeString(module.filename, codigo)   // la próxima vez que se ejecute ya usa la versión nueva
  } catch (e) {}
}

// ================= Arranque =================
await autoActualizar()
const params = args.queryParameters || {}
const textoAtajo = args.shortcutParameter || (args.plainTexts && args.plainTexts[0]) || params.texto

if (textoAtajo) {                                   // viene de la automatización de la notificación de TR
  const r = await apuntarDesdeNotificacion(typeof textoAtajo === "string" ? textoAtajo : JSON.stringify(textoAtajo))
  Script.setShortcutOutput(r)
  if (config.runsInApp) { const a = new Alert(); a.title = "Mi Cartera"; a.message = r; a.addAction("OK"); await a.present() }
} else if (config.runsInWidget || config.runsInAccessoryWidget) {
  const estado = await cargarEstado()
  let w
  try {
    const res = await datosWidget(estado)
    await revisarAlertas(estado, res)
    w = crearWidget(res, estado, config.widgetFamily)
  } catch (e) {
    const c = await leerJSON(RUTA_CACHE, null)
    if (c) { c.offline = true; w = crearWidget(c, estado, config.widgetFamily) }
    else { w = new ListWidget(); w.backgroundColor = NEGRO; txt(w, "Sin datos ahora", Font.semiboldSystemFont(13), BLANCO); txt(w, String(e).slice(0, 80), Font.regularSystemFont(10), GRIS, 3) }
  }
  Script.setWidget(w)
} else {
  const estado = await cargarEstado()
  await abrirApp(estado, params.ver)
}
Script.complete()
