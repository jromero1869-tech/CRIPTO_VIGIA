# Vigía cripto

Análisis técnico de BTC, ETH y XRP contra el euro, con velas de 1 h, 4 h o diarias y avisos por Telegram. No necesitas servidor ni tener el Mac encendido: GitHub ejecuta el vigilante cada hora y aloja el panel, gratis.

- **Panel** (`index.html`): gráfico de velas con EMA 9/21/200, volumen y RSI, la lectura actual, las últimas señales, un backtest con comisiones y tu cartera de Kraken con FIFO. Funciona en el iPad y en el Mac.
- **Vigilante** (`watcher.js` + `.github/workflows/vigilante.yml`): cada hora, a los 3 minutos del cierre de la vela, revisa los tres pares y te manda un Telegram si hay señal.
- **Indicadores** (`indicators.js`): los usan el panel y el vigilante, así que lo que ves en pantalla es lo mismo que te avisa.

## Cómo puntúa una señal

| Condición en la vela cerrada | Puntos |
|---|---|
| Cruce de EMA 9 sobre EMA 21 (o por debajo) | ±2 |
| RSI sale de sobreventa (<30) o de sobrecompra (>70) | ±2 |
| El histograma del MACD cambia de signo | ±1 |
| Volumen ≥ 2 × media de 20 h en vela del mismo color | ±1 |
| Precio a favor de la EMA 200 (solo si ya hay algo) | ±1 |
| Dólar (DXY) a favor o en contra (solo si ya hay algo) | ±1 |

Te avisa con **+3 o más** (posible giro alcista) o con **−3 o menos** (posible giro bajista). Aparte, te avisa cuando las bandas de Bollinger se comprimen al 15 % más estrecho de las últimas 120 velas: suele preceder a un movimiento fuerte, aunque no dice hacia dónde. A las 8:00 te llega además un resumen de los tres pares.

**El dólar (DXY).** Funciona como filtro: si ya hay una señal, un dólar débil (DXY por debajo de su EMA de 50 velas) refuerza las compras y resta a las ventas, y un dólar fuerte hace lo contrario. El DXY se aproxima con EUR/USD, que es el 57,6 % del índice, porque Binance lo ofrece cada hora con años de histórico; así el panel, el backtest y los avisos usan exactamente el mismo dato. Ojo: operando en pares contra el euro, parte del efecto dólar ya viene descontado. Si el dólar se fortalece, el euro cae, y BTC/EUR baja menos que BTC/USD. Por eso el backtest compara siempre el resultado con y sin este filtro. Para desactivarlo, pon `"dxyWeight": 0` en `config.json`.

## Ajustes de la estrategia

Los avisos se configuran en `config.json`, editándolo directamente en GitHub (abre el archivo y pulsa el lápiz). Los valores de partida vienen del primer backtest: en velas de 1 h, las comisiones se comían toda la ventaja.

| Ajuste | Valor inicial | Qué hace |
|---|---|---|
| `interval` | `"1d"` | Marco temporal de los avisos: `"1h"`, `"4h"` o `"1d"`. |
| `threshold` | `2` | Puntos necesarios para avisar. Más alto, menos señales y más exigentes. |
| `trendOnly` | `true` | Solo avisa de compras con el precio sobre la EMA 200. Las ventas avisan siempre, porque sirven para salir. |
| `stopMode` | `"pct"` | Stop y objetivo en porcentaje (`"pct"`) o en múltiplos de ATR (`"atr"`). Los avisos de compra incluyen el stop y el objetivo calculados así. |
| `stopPct` / `takePct` | `6` / `12` | Stop al −6 % y objetivo al +12 % del precio de entrada (0 = sin objetivo). |
| `stopAtr` / `takeAtr` | `2` / `4` | Lo mismo en múltiplos de ATR, si `stopMode` es `"atr"`. |
| `dxyWeight` | `1` | Peso del filtro del dólar (0 = desactivado). |

Antes de cambiar `config.json`, prueba la combinación en el panel con el botón **«Los 3 pares»** y un periodo de 2 o 3 años: ejecuta la misma configuración en BTC, ETH y XRP y da un resumen conjunto. Si una configuración solo funciona en un par, probablemente es casualidad. Los ajustes del backtest se guardan en tu navegador y no tocan los avisos. Fíjate sobre todo en la cifra **«Antes de comisiones»**: si es negativa, las señales no tienen ventaja y no hay ajuste de stop que lo arregle. Si es positiva pero la neta es negativa, el problema son los costes, y la solución es operar menos o con órdenes límite (comisión *maker*, 0,25 %).

## Puesta en marcha (unos 15 minutos)

### 1. Bot de Telegram
1. En Telegram, abre **@BotFather**, escribe `/newbot` y sigue los pasos. Al final te dará un **token** parecido a `123456:ABC-...`.
2. Abre el chat con tu bot nuevo y mándale cualquier mensaje («hola»).
3. En el navegador, abre `https://api.telegram.org/botTU_TOKEN/getUpdates`, sustituyendo TU_TOKEN por el tuyo. Busca `"chat":{"id":` y apunta ese número: es tu **chat id**.

### 2. Repositorio en GitHub
1. Crea una cuenta en github.com si no la tienes.
2. Crea un repositorio nuevo llamado `cripto-vigia`, **público** (lo exige GitHub Pages en el plan gratuito). No hay nada personal en él: tus claves van en secretos cifrados y tu CSV de Kraken nunca se sube.
3. Pulsa **Add file → Upload files** y arrastra `index.html`, `indicators.js`, `watcher.js`, `config.json` y `LEEME.md`.
4. Para el flujo de trabajo, pulsa **Add file → Create new file**, escribe como nombre `.github/workflows/vigilante.yml` y pega el contenido de ese archivo. Lo hago así porque el Finder oculta las carpetas que empiezan por punto.

### 3. Claves
En el repositorio, ve a **Settings → Secrets and variables → Actions**:
- En la pestaña **Secrets**, crea `TELEGRAM_TOKEN` (el token) y `TELEGRAM_CHAT_ID` (el número).
- En la pestaña **Variables**, crea `PANEL_URL` con la dirección del paso 4. Así los avisos llevan un enlace al panel.

### 4. Publicar el panel
Ve a **Settings → Pages**, elige **Deploy from a branch**, rama `main`, carpeta `/ (root)`, y guarda. En un par de minutos estará en `https://TU_USUARIO.github.io/cripto-vigia/`.

En el iPad, abre esa dirección en Safari y pulsa **Compartir → Añadir a pantalla de inicio**. Se abrirá a pantalla completa, como una app.

### 5. Probar
Ve a **Actions → Vigilante cripto → Run workflow** y deja el modo en `test`. En menos de un minuto te llegará un Telegram con el estado de los tres pares. A partir de ahí funciona solo, cada hora.

## A tener en cuenta
- **Retrasos**: GitHub no garantiza la hora exacta de las tareas programadas. Lo normal es que lleguen entre 3 y 15 minutos después del cierre de la vela; en horas punta, algo más. Para velas de 4 h o diarias no importa.
- **60 días**: si el repositorio pasa 60 días sin ningún cambio, GitHub pausa las tareas programadas y te avisa por correo. Para reactivarlas basta con pulsar *Enable workflow* en Actions o con editar cualquier archivo.
- **Datos**: el vigilante intenta primero con Binance. Si Binance bloquea los servidores de GitHub, que están en EE. UU., usa Kraken automáticamente; el aviso indica la fuente.
- **Comisión**: el backtest parte de un 0,40 % por lado, la comisión taker del nivel inicial de Kraken Pro. Ajústala a tu nivel real.
- **Cartera**: el CSV se procesa en el navegador y se guarda solo en ese dispositivo. Únicamente calcula los pares contra EUR. Las permutas entre criptos y los depósitos traídos de otras plataformas hay que revisarlos aparte.

## Alternativa: ejecutarlo en el Mac
Con Node 20 o posterior instalado:
```
export TELEGRAM_TOKEN=... TELEGRAM_CHAT_ID=...
node watcher.js --test   # mensaje de prueba
node watcher.js --dry    # muestra en pantalla lo que enviaría
```
Solo avisa mientras el Mac está encendido y despierto. Por eso GitHub es la opción recomendada.

---
Herramienta de análisis técnico, no asesoramiento financiero. Las señales describen condiciones que en el pasado acompañaron giros; no predicen el precio.
