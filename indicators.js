/*
 * Indicadores técnicos, señales y backtest.
 * Lo usan a la vez el panel (navegador) y el vigilante (Node), para que
 * las señales que ves en pantalla sean exactamente las que te avisan.
 *
 * Velas: [{t (ms apertura), o, h, l, c, v}] ordenadas de antigua a reciente.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Ind = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_CFG = {
    emaFast: 9, emaSlow: 21, emaTrend: 200,
    rsiLen: 14, rsiLow: 30, rsiHigh: 70,
    macdFast: 12, macdSlow: 26, macdSignal: 9,
    bbLen: 20, bbMult: 2, squeezeLookback: 120, squeezePct: 0.15,
    volLen: 20, volMult: 2,
    threshold: 3,          // puntos para considerar señal
    feePct: 0.40,          // comisión por lado (%) — Kraken Pro taker, nivel inicial
    stopPct: 3,            // stop-loss (%) en el backtest; 0 = sin stop
    takePct: 6,            // take-profit (%) en el backtest; 0 = sin objetivo
    dxyEma: 50,            // EMA (en velas) del índice dólar
    dxyWeight: 1,          // puntos que suma/resta el dólar; 0 = no se usa
    trendOnly: false,      // true = solo compra con el precio sobre la EMA de tendencia
    stopMode: 'pct',       // 'pct' = stop/objetivo en %; 'atr' = en múltiplos de ATR
    atrLen: 14, stopAtr: 2, takeAtr: 4  // stop y objetivo en ATR (0 = sin objetivo)
  };

  /*
   * Índice dólar aproximado a partir de EUR/USD (el euro pesa el 57,6 % del DXY
   * y el resto de sus divisas se mueve muy pegado a él frente al dólar).
   * Devuelve, alineado con las velas cripto, 1 / EURUSD rellenando huecos.
   */
  function dxyFromFx(candles, fx) {
    if (!fx || !fx.length) return null;
    const m = new Map(fx.map(k => [k.t, 1 / k.c]));
    let last = null; let j = 0; const fxs = fx.slice().sort((a, b) => a.t - b.t);
    return candles.map(k => {
      if (m.has(k.t)) last = m.get(k.t);
      else { while (j < fxs.length && fxs[j].t <= k.t) { last = 1 / fxs[j].c; j++; } }
      return last;
    });
  }

  function emaSparse(a, n) {
    const out = new Array(a.length).fill(null); const st = a.findIndex(x => x != null);
    if (st < 0) return out;
    const e = ema(a.slice(st).map((x, i, arr) => x != null ? x : arr[i - 1]), n);
    for (let i = 0; i < e.length; i++) out[st + i] = e[i];
    return out;
  }

  function sma(a, n) {
    const out = new Array(a.length).fill(null); let s = 0;
    for (let i = 0; i < a.length; i++) {
      s += a[i]; if (i >= n) s -= a[i - n];
      if (i >= n - 1) out[i] = s / n;
    }
    return out;
  }

  function ema(a, n) {
    const out = new Array(a.length).fill(null); const k = 2 / (n + 1);
    if (a.length < n) return out;
    let prev = 0; for (let i = 0; i < n; i++) prev += a[i]; prev /= n; out[n - 1] = prev;
    for (let i = n; i < a.length; i++) { prev = a[i] * k + prev * (1 - k); out[i] = prev; }
    return out;
  }

  // RSI de Wilder
  function rsi(c, n) {
    const out = new Array(c.length).fill(null);
    if (c.length <= n) return out;
    let g = 0, l = 0;
    for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
    g /= n; l /= n; out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    for (let i = n + 1; i < c.length; i++) {
      const d = c[i] - c[i - 1];
      g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n;
      out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
    return out;
  }

  function macd(c, f, s, sig) {
    const ef = ema(c, f), es = ema(c, s);
    const line = c.map((_, i) => ef[i] == null || es[i] == null ? null : ef[i] - es[i]);
    const start = line.findIndex(x => x != null);
    const sigArr = new Array(c.length).fill(null);
    if (start >= 0) {
      const e = ema(line.slice(start), sig);
      for (let i = 0; i < e.length; i++) sigArr[start + i] = e[i];
    }
    const hist = line.map((x, i) => x == null || sigArr[i] == null ? null : x - sigArr[i]);
    return { line, signal: sigArr, hist };
  }

  function bollinger(c, n, m) {
    const mid = sma(c, n), up = [], lo = [], width = [];
    for (let i = 0; i < c.length; i++) {
      if (mid[i] == null) { up.push(null); lo.push(null); width.push(null); continue; }
      let v = 0; for (let j = i - n + 1; j <= i; j++) v += (c[j] - mid[i]) ** 2;
      const sd = Math.sqrt(v / n);
      up.push(mid[i] + m * sd); lo.push(mid[i] - m * sd); width.push((2 * m * sd) / mid[i]);
    }
    return { mid, up, lo, width };
  }

  // Percentil (0–1) del valor actual dentro de la ventana previa
  function pctRank(arr, i, look) {
    const x = arr[i]; if (x == null) return null;
    let n = 0, below = 0;
    for (let j = Math.max(0, i - look); j < i; j++) { if (arr[j] == null) continue; n++; if (arr[j] < x) below++; }
    return n < 20 ? null : below / n;
  }

  // ATR de Wilder
  function atr(candles, n) {
    const out = new Array(candles.length).fill(null); if (candles.length <= n) return out;
    const tr = candles.map((k, i) => i === 0 ? k.h - k.l : Math.max(k.h - k.l, Math.abs(k.h - candles[i - 1].c), Math.abs(k.l - candles[i - 1].c)));
    let a = 0; for (let i = 1; i <= n; i++) a += tr[i]; a /= n; out[n] = a;
    for (let i = n + 1; i < candles.length; i++) { a = (a * (n - 1) + tr[i]) / n; out[i] = a; }
    return out;
  }

  function compute(candles, cfgIn) {
    const cfg = Object.assign({}, DEFAULT_CFG, cfgIn || {});
    const c = candles.map(k => k.c), v = candles.map(k => k.v);
    return {
      cfg,
      emaFast: ema(c, cfg.emaFast), emaSlow: ema(c, cfg.emaSlow), emaTrend: ema(c, cfg.emaTrend),
      rsi: rsi(c, cfg.rsiLen),
      macd: macd(c, cfg.macdFast, cfg.macdSlow, cfg.macdSignal),
      bb: bollinger(c, cfg.bbLen, cfg.bbMult),
      volAvg: sma(v, cfg.volLen),
      atr: atr(candles, cfg.atrLen)
    };
  }

  /*
   * Puntuación por vela. Positivo = alcista, negativo = bajista.
   *  ±2 cruce EMA rápida/lenta
   *  ±2 RSI sale de sobreventa/sobrecompra
   *  ±1 histograma MACD cambia de signo
   *  ±1 pico de volumen (>= volMult × media) en vela del mismo sentido
   *  ±1 filtro de tendencia: precio a favor de la EMA 200 (solo suma si ya hay señal)
   *  aviso aparte: compresión de Bollinger (volatilidad en mínimos → posible ruptura)
   */
  function signals(candles, cfgIn, extra) {
    const ind = compute(candles, cfgIn); const cfg = ind.cfg;
    ind.dxy = extra && extra.dxy ? extra.dxy : null;
    ind.dxyE = ind.dxy ? emaSparse(ind.dxy, cfg.dxyEma) : null;
    const out = [];
    for (let i = 0; i < candles.length; i++) {
      const k = candles[i]; let score = 0; const why = [];
      if (i > 0) {
        const f0 = ind.emaFast[i - 1], s0 = ind.emaSlow[i - 1], f1 = ind.emaFast[i], s1 = ind.emaSlow[i];
        if (f0 != null && s0 != null && f1 != null && s1 != null) {
          if (f0 <= s0 && f1 > s1) { score += 2; why.push(`Cruce alcista EMA ${cfg.emaFast}/${cfg.emaSlow}`); }
          if (f0 >= s0 && f1 < s1) { score -= 2; why.push(`Cruce bajista EMA ${cfg.emaFast}/${cfg.emaSlow}`); }
        }
        const r0 = ind.rsi[i - 1], r1 = ind.rsi[i];
        if (r0 != null && r1 != null) {
          if (r0 < cfg.rsiLow && r1 >= cfg.rsiLow) { score += 2; why.push(`RSI sale de sobreventa (${r1.toFixed(0)})`); }
          if (r0 > cfg.rsiHigh && r1 <= cfg.rsiHigh) { score -= 2; why.push(`RSI sale de sobrecompra (${r1.toFixed(0)})`); }
        }
        const h0 = ind.macd.hist[i - 1], h1 = ind.macd.hist[i];
        if (h0 != null && h1 != null) {
          if (h0 <= 0 && h1 > 0) { score += 1; why.push('MACD gira al alza'); }
          if (h0 >= 0 && h1 < 0) { score -= 1; why.push('MACD gira a la baja'); }
        }
        const va = ind.volAvg[i - 1];
        if (va && k.v >= cfg.volMult * va) {
          const x = (k.v / va).toFixed(1);
          if (k.c > k.o) { score += 1; why.push(`Volumen ×${x} en vela verde`); }
          else if (k.c < k.o) { score -= 1; why.push(`Volumen ×${x} en vela roja`); }
        }
        const tr = ind.emaTrend[i];
        if (tr != null && score !== 0) {
          if (score > 0 && k.c > tr) { score += 1; why.push(`A favor de tendencia (sobre EMA ${cfg.emaTrend})`); }
          if (score < 0 && k.c < tr) { score -= 1; why.push(`A favor de tendencia (bajo EMA ${cfg.emaTrend})`); }
        }
        // Filtro del dólar: dólar débil favorece compras, dólar fuerte favorece ventas
        const w = cfg.dxyWeight, dx = ind.dxy && ind.dxy[i], de = ind.dxyE && ind.dxyE[i];
        if (w > 0 && dx != null && de != null && score !== 0) {
          const weak = dx < de;
          if (score > 0) { score += weak ? w : -w; why.push(weak ? 'Dólar débil a favor (DXY bajo su media)' : 'Dólar fuerte en contra (DXY sobre su media)'); }
          else { score += weak ? w : -w; why.push(weak ? 'Dólar débil en contra (DXY bajo su media)' : 'Dólar fuerte a favor (DXY sobre su media)'); }
        }
      }
      const wr = pctRank(ind.bb.width, i, cfg.squeezeLookback);
      const squeeze = wr != null && wr <= cfg.squeezePct;
      let side = score >= cfg.threshold ? 'buy' : score <= -cfg.threshold ? 'sell' : null;
      let blocked = false;
      if (side === 'buy' && cfg.trendOnly && !(ind.emaTrend[i] != null && k.c > ind.emaTrend[i])) { side = null; blocked = true; }
      out.push({ t: k.t, score, side, why, squeeze, blocked, rsi: ind.rsi[i] });
    }
    return { ind, sig: out };
  }

  /*
   * Backtest solo largo: entra a la apertura de la vela siguiente a una señal
   * de compra; sale con señal de venta, stop-loss o take-profit (lo que llegue
   * antes; si en la misma vela tocan ambos, se asume el stop, que es lo prudente).
   * Comisión aplicada a la entrada y a la salida.
   */
  function backtest(candles, cfgIn, extra) {
    const { sig, ind } = signals(candles, cfgIn, extra); const cfg = ind.cfg;
    const fee = cfg.feePct / 100; const trades = []; let pos = null; let eq = 1, peak = 1, maxDD = 0;
    const curve = [];
    for (let i = 1; i < candles.length; i++) {
      const k = candles[i];
      const close = (exit, reason) => {
        const ret = (exit * (1 - fee)) / (pos.entry * (1 + fee)) - 1;
        eq *= 1 + ret; trades.push({ inT: pos.t, outT: k.t, entry: pos.entry, exit, ret, reason }); pos = null;
      };
      // 1) Señal de venta de la vela anterior: se sale a la apertura
      if (pos && sig[i - 1].side === 'sell') close(k.o, 'Señal venta');
      // 2) Señal de compra de la vela anterior: se entra a la apertura
      if (!pos && sig[i - 1].side === 'buy') {
        pos = { t: k.t, entry: k.o };
        const a = ind.atr[i - 1];
        if (cfg.stopMode === 'atr' && a) {
          pos.stop = cfg.stopAtr > 0 ? k.o - cfg.stopAtr * a : null;
          pos.take = cfg.takeAtr > 0 ? k.o + cfg.takeAtr * a : null;
        } else {
          pos.stop = cfg.stopPct > 0 ? k.o * (1 - cfg.stopPct / 100) : null;
          pos.take = cfg.takePct > 0 ? k.o * (1 + cfg.takePct / 100) : null;
        }
      }
      // 3) Stop / objetivo dentro de la vela (incluida la de entrada)
      if (pos) {
        const stop = pos.stop, take = pos.take;
        if (stop != null && k.l <= stop) close(Math.min(stop, k.o), 'Stop');
        else if (take != null && k.h >= take) close(Math.max(take, k.o), 'Objetivo');
      }
      const mark = pos ? eq * (k.c * (1 - fee)) / (pos.entry * (1 + fee)) : eq;
      peak = Math.max(peak, mark); maxDD = Math.max(maxDD, 1 - mark / peak);
      curve.push({ t: k.t, eq: mark });
    }
    const wins = trades.filter(x => x.ret > 0).length;
    const first = candles[0].c, last = candles[candles.length - 1].c;
    const gp = trades.filter(x => x.ret > 0).reduce((s, x) => s + x.ret, 0);
    const gl = -trades.filter(x => x.ret <= 0).reduce((s, x) => s + x.ret, 0);
    return {
      trades, curve, open: pos,
      totalRet: (curve.length ? curve[curve.length - 1].eq : 1) - 1,
      holdRet: last / first - 1,
      winRate: trades.length ? wins / trades.length : null,
      profitFactor: gl > 0 ? gp / gl : (gp > 0 ? Infinity : null),
      maxDD
    };
  }

  return { DEFAULT_CFG, sma, ema, rsi, macd, bollinger, atr, compute, signals, backtest, dxyFromFx };
});
