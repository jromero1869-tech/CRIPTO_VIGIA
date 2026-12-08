#!/usr/bin/env node
/*
 * Vigilante: descarga las velas de 1 h, calcula las señales y avisa por Telegram.
 * Pensado para ejecutarse una vez por hora (GitHub Actions o launchd en el Mac).
 *
 *   node watcher.js          → revisa y avisa si hay señal nueva
 *   node watcher.js --test   → manda un mensaje de prueba con el estado actual
 *   node watcher.js --dry    → igual que el normal, pero imprime en vez de enviar
 *
 * Variables de entorno: TELEGRAM_TOKEN, TELEGRAM_CHAT_ID, PANEL_URL (opcional),
 * STATE_FILE (opcional, por defecto state.json).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const Ind = require('./indicators.js');

const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const STATE_FILE = process.env.STATE_FILE || path.join(__dirname, 'state.json');
const TZ = CONFIG.alerts.timezone || 'Europe/Madrid';
const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry');
const TEST = args.has('--test');
const IV = { '1h': { ms: 3600e3, kraken: 60, label: '1 h' }, '4h': { ms: 4 * 3600e3, kraken: 240, label: '4 h' }, '1d': { ms: 86400e3, kraken: 1440, label: '1 día' } }[CONFIG.interval || '1h'];
if (!IV) throw new Error('interval en config.json debe ser 1h, 4h o 1d');
const BAR = IV.ms;

// ---------- Datos de mercado ----------
async function getJSON(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'cripto-vigia/1.0' } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

async function fromBinance(symbol) {
  const hosts = ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api1.binance.com'];
  let last;
  for (const h of hosts) {
    try {
      const rows = await getJSON(`${h}/api/v3/klines?symbol=${symbol}&interval=${CONFIG.interval || '1h'}&limit=500`);
      const now = Date.now();
      return rows.filter(r => r[6] < now) // solo velas cerradas
        .map(r => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] }));
    } catch (e) { last = e; }
  }
  throw last;
}

async function fromKraken(pair) {
  const j = await getJSON(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${IV.kraken}`);
  if (j.error && j.error.length) throw new Error(j.error.join(', '));
  const key = Object.keys(j.result).find(k => k !== 'last');
  const rows = j.result[key];
  rows.pop(); // la última es la vela en curso
  return rows.map(r => ({ t: r[0] * 1000, o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[6] }));
}

async function candlesFor(p) {
  try { return { src: 'Binance', candles: await fromBinance(p.binance) }; }
  catch (e) {
    console.warn(`Binance no disponible para ${p.name} (${e.message}); uso Kraken`);
    return { src: 'Kraken', candles: await fromKraken(p.kraken) };
  }
}

// ---------- Telegram ----------
async function send(text) {
  if (DRY) { console.log('--- mensaje ---\n' + text + '\n'); return; }
  const token = process.env.TELEGRAM_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) throw new Error('Faltan TELEGRAM_TOKEN o TELEGRAM_CHAT_ID');
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true })
  });
  const j = await r.json();
  if (!j.ok) throw new Error('Telegram: ' + j.description);
}

// ---------- Formato ----------
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function eur(x) {
  const d = x >= 1000 ? 0 : x >= 10 ? 2 : 4;
  return x.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' €';
}
const hora = t => new Date(t).toLocaleString('es-ES', { timeZone: TZ, weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const panel = () => process.env.PANEL_URL ? `\n<a href="${esc(process.env.PANEL_URL)}">Abrir panel</a>` : '';

function trendText(ind, i, price) {
  const t = ind.emaTrend[i];
  if (t == null) return '';
  return price > t ? 'sobre EMA 200 (tendencia alcista)' : 'bajo EMA 200 (tendencia bajista)';
}

function signalMsg(p, k, s, ind, i, src) {
  const up = s.side === 'buy';
  return [
    `${up ? '🟢' : '🔴'} <b>${esc(p.name)} · posible giro ${up ? 'alcista' : 'bajista'}</b> (${s.score > 0 ? '+' : ''}${s.score})`,
    `Vela de ${IV.label} cerrada: ${hora(k.t + BAR)}`,
    `Precio ${eur(k.c)} · RSI ${s.rsi != null ? s.rsi.toFixed(0) : '–'} · ${trendText(ind, i, k.c)}`,
    ...s.why.map(w => '• ' + esc(w)),
    ...(up ? [levels(k.c, ind, i)] : []),
    `<i>Datos: ${src}. Señal técnica, no garantía.</i>` + panel()
  ].join('\n');
}

// Stop y objetivo orientativos para una compra, con las mismas reglas que el backtest
function levels(px, ind, i) {
  const c = Object.assign({}, Ind.DEFAULT_CFG, CONFIG.signals), a = ind.atr[i];
  let stop, take, how;
  if (c.stopMode === 'atr' && a) { stop = c.stopAtr > 0 ? px - c.stopAtr * a : null; take = c.takeAtr > 0 ? px + c.takeAtr * a : null; how = `${c.stopAtr} / ${c.takeAtr} × ATR`; }
  else { stop = c.stopPct > 0 ? px * (1 - c.stopPct / 100) : null; take = c.takePct > 0 ? px * (1 + c.takePct / 100) : null; how = `${c.stopPct} % / ${c.takePct} %`; }
  return `🎯 Stop ${stop != null ? eur(stop) : '–'} · Objetivo ${take != null ? eur(take) : '–'} (${how}, sobre el precio de cierre)`;
}

function squeezeMsg(p, k, s, src) {
  return [
    `🟡 <b>${esc(p.name)} · volatilidad en mínimos</b>`,
    `Las bandas de Bollinger están en su 15 % más estrecho de las últimas ${CONFIG.signals.squeezeLookback} velas de ${IV.label}: suele preceder a un movimiento fuerte, sin decir hacia dónde.`,
    `Precio ${eur(k.c)} · RSI ${s.rsi != null ? s.rsi.toFixed(0) : '–'} · ${hora(k.t + BAR)}`,
    `<i>Datos: ${src}.</i>` + panel()
  ].join('\n');
}

function statusLine(p, candles, res) {
  const i = candles.length - 1, k = candles[i], s = res.sig[i], ind = res.ind;
  const back = Math.max(1, Math.round(86400e3 / BAR));
  const d24 = candles.length > back ? (k.c / candles[i - back].c - 1) * 100 : null;
  return `<b>${esc(p.name)}</b> ${eur(k.c)}` +
    (d24 != null ? ` (${d24 >= 0 ? '+' : ''}${d24.toFixed(1).replace('.', ',')} % 24 h)` : '') +
    `\nRSI ${s.rsi != null ? s.rsi.toFixed(0) : '–'} · ${trendText(ind, i, k.c)}` +
    (s.squeeze ? ' · volatilidad comprimida' : '');
}

function dollarLine(fx) {
  if (!fx) return CONFIG.dxy ? '<b>Dólar</b>: sin datos de EUR/USD, señales calculadas sin filtro DXY' : '';
  const d = fx.map(k => 1 / k.c), e = Ind.ema(d, CONFIG.signals.dxyEma || 50);
  const i = d.length - 1, last = fx[i].c;
  const back = Math.max(1, Math.round(86400e3 / BAR));
  const ago = fx.length > back ? (fx[i - back].c / last - 1) * 100 : null; // variación del dólar
  return `<b>Dólar</b> (DXY aprox., EUR/USD ${last.toFixed(4).replace('.', ',')}): ` +
    (e[i] == null ? 'sin datos suficientes' : d[i] > e[i] ? 'fuerte, sobre su media' : 'débil, bajo su media') +
    (ago != null ? ` · ${ago >= 0 ? '+' : ''}${ago.toFixed(2).replace('.', ',')} % 24 h` : '');
}

// ---------- Estado ----------
function loadState() { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; } }
function saveState(st) { fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2)); }

function localParts(d) {
  const f = new Intl.DateTimeFormat('es-ES', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const o = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
  return { day: `${o.year}-${o.month}-${o.day}`, hour: +o.hour };
}

// ---------- Principal ----------
async function main() {
  const st = loadState(); st.pairs = st.pairs || {};
  const status = []; const msgs = [];

  // Índice dólar (aprox. vía EUR/USD); si falla, se sigue sin él
  let fx = null;
  if (CONFIG.dxy && (CONFIG.signals.dxyWeight ?? 1) > 0) {
    try { fx = (await candlesFor({ name: 'EUR/USD', ...CONFIG.dxy })).candles; }
    catch (e) { console.warn('DXY no disponible: ' + e.message); }
  }

  for (const p of CONFIG.pairs) {
    let data;
    try { data = await candlesFor(p); }
    catch (e) { console.error(`Sin datos para ${p.name}: ${e.message}`); continue; }
    const { candles, src } = data;
    if (candles.length < 60) { console.error(`${p.name}: pocas velas (${candles.length})`); continue; }
    const res = Ind.signals(candles, CONFIG.signals, { dxy: Ind.dxyFromFx(candles, fx) });
    status.push(statusLine(p, candles, res));

    const ps = st.pairs[p.name] || {};
    const lastT = candles[candles.length - 1].t;
    // Primera vez: solo la última vela. Si el ejecutor se retrasó, como mucho las 3 últimas.
    const from = Math.max(ps.lastChecked != null ? ps.lastChecked + 1 : lastT, lastT - 2 * BAR);
    for (let i = 0; i < candles.length; i++) {
      const k = candles[i]; if (k.t < from) continue;
      const s = res.sig[i];
      if (s.side) msgs.push(signalMsg(p, k, s, res.ind, i, src));
      const prevSq = i > 0 ? res.sig[i - 1].squeeze : false;
      if (CONFIG.alerts.squeeze && s.squeeze && !prevSq) msgs.push(squeezeMsg(p, k, s, src));
    }
    st.pairs[p.name] = { lastChecked: lastT, src };
  }

  const dollar = dollarLine(fx);
  if (dollar) status.push(dollar);

  if (TEST) {
    await send('✅ <b>Vigilante cripto funcionando</b>\n\n' + status.join('\n\n') + panel());
    saveState(loadState()); // la prueba no marca velas como revisadas
    return;
  }

  for (const m of msgs) await send(m);

  const lp = localParts(new Date());
  const sh = CONFIG.alerts.dailySummaryHour;
  if (sh != null && lp.hour >= sh && lp.hour < sh + 3 && st.lastSummary !== lp.day && status.length) {
    await send('☀️ <b>Resumen de las ' + sh + ':00</b>\n\n' + status.join('\n\n') + panel());
    st.lastSummary = lp.day;
  }

  saveState(st);
  console.log(`OK · ${msgs.length} aviso(s) · ${new Date().toISOString()}`);
}

main().catch(e => { console.error(e); process.exit(1); });
