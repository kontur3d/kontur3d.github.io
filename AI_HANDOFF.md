# KONTUR 3D — Brief Handoff for AI Assistants

## 1. Overview
- **Brand:** `KONTUR 3D` (3D-printing studio storefront, Russian UI, shipping across RF)
- **Live URL:** `https://kontur3d.github.io/`
- **Admin Panel:** `https://kontur3d.github.io/admin.html` (GitHub Contents API, token stored in `localStorage` key `kontur3d_github_token` — never commit tokens!)
- **Repo:** `https://github.com/kontur3d/kontur3d.github.io` (branch `main`, GitHub Pages auto-deploys on push)
- **Order Backend:** Cloudflare Worker `https://layer3d-orders.sizgaming1.workers.dev` (source in `cloudflare-worker.js` — **must be redeployed manually in Cloudflare Quick Edit → Deploy** after edits)
- **Stack:** Pure static HTML + CSS + vanilla JS (**no build step, no bundler, no npm dependencies**).

## 2. File Map
| Area | Files | Purpose |
|---|---|---|
| Storefront | `index.html`, `app.js` | Hero slideshow (4 slides), catalog, cart drawer, delivery calc, modals |
| Styles | `design-tokens.css`, `styles.css` | Design variables live in **`design-tokens.css`**, layout/components in `styles.css` |
| Pricing & Data | `config.js`, `pricing.js`, `materials-library.js`, `cities-ru.js`, `delivery.js` | Branding, formula pricing, RU cities & shipping calc |
| Catalog JSON | `products.json`, `categories.json`, `colors.json` | Live store data (do NOT overwrite accidentally when deploying code) |
| **Skykontur** (3D city map) | `map.html`, `map.js`, `map-config.json` | Leaflet/OSM area selector, sends `map.osm` + order |
| **QRkontur** (3D QR plaque) | `qr.html`, `qr.js`, `qr-config.json`, `qr-export-3d.js`, `vendor/qrcode.min.js` | Live QR builder, sends `qr-code.svg` + `qr-order.json`; browser `.3MF/.STL` export lives in Admin |
| **Trackkontur** (music plaque) | `track.html`, `track.js`, `track-config.json` | Spotify / Yandex Music / Classic / Cover builder, sends `track-card.svg` + `track-order.json` (+ `cover.jpg` if uploaded) |
| Admin Panel | `admin.html`, `admin.js` | Tabs: stats, products (drag-and-drop multi-photo + live preview + hidden `model_url`), categories, colors, `Skykontur` / `QRkontur` / `Trackkontur` config + QR `.3MF/.STL` exporter (drag-and-drop `qr-order.json`) |
| Telegram Worker | `cloudflare-worker.js` | Validates orders, fetches `map.osm`, proxies Spotify oEmbed, sends **all files in one Telegram album (`sendMediaGroup`)** with caption |
| Local 3MF Builder | `tools/build_track_3mf.py` | Pure Python 3 (Windows `System.Drawing` for exact fonts/icons) auto-reads `track-order.json` + `track-card.svg` from its own folder → outputs pre-colored Bambu Studio / OrcaSlicer `track.3mf` |
| Analytics | `metrika.js` | Yandex.Metrika counter **`115259363`** (`webvisor:true`, `ecommerce:"dataLayer"`), skipped on `localhost` |

## 3. Current Cache Versions (bump `?v=N` on every edit!)
- `styles.css?v=59` (across all 5 HTML files)
- `app.js?v=45` · `map.js?v=11` · `qr.js?v=6` · `track.js?v=13` · `admin.js?v=27`
- `qr-export-3d.js?v=2` · `metrika.js?v=1` · `config.js?v=9` · `pricing.js?v=1`

## 4. Yandex.Metrika (`115259363`)
Loaded on `index.html`, `map.html`, `qr.html`, `track.html` (intentionally omitted from `admin.html`).
- **Ecommerce (`dataLayer`):** `detail` (view product), `add` (add to cart), `purchase` (catalog/cart order with RUB revenue).
- **Configured JS goals:** `view_product`, `add_to_cart`, `open_cart`, `order_submit`, `custom_order_submit`, `map_order_submit`, `qr_order_submit`, `track_order_submit`.

## 5. Key Conventions & Gotchas
1. **CSS `[hidden]` override:** Explicit `display: flex/grid` overrides HTML `[hidden]`. Always pair `[hidden] { display: none; }` for toggleable containers.
2. **Button classes:** Use `.btn-admin-secondary` (there is NO `.btn-secondary`).
3. **Builder checkout UX (all 3 tools):** Right config panel shows params + live summary box (`#*ParamsSummary`) + `Перейти к оформлению` button; clicking opens checkout modal (`#*CheckoutModal`) with summary at the **bottom** (below `Комментарий`, above `Подтвердить заказ`).
4. **Trackkontur rules:** Players (`spotify`, `yandex`, `classic`) have fixed width (`12 см`, no size selector) and grow vertically when QR is enabled. `cover` ("Просто обложка") has 4 square sizes and NO QR option. 3D canvas preview is intentionally removed (`trackPreview3d` guard in `track.js` is harmless).
5. **Skykontur rules:** Starts with NO area preset selected (free world map zoom). Re-clicking active km preset toggles it off. Pricing uses base size price + common `area_multiplier` (`1.5`).
6. **QRkontur rules:** Dynamic rectangular height when caption text is entered (`qr.js`). Browser `.3MF/.STL` export stays in Admin only (not exposed to shoppers).
7. **3MF export:** Both `qr-export-3d.js` and `tools/build_track_3mf.py` include Bambu Studio / OrcaSlicer `Metadata/model_settings.config` + `Metadata/project_settings.config` (`filament_colour`, `extruder`, `wall_generator: "arachne"`). Open via **File → Open Project** in Bambu Studio.
8. **Security:** Never ask users to paste GitHub tokens, Telegram bot tokens, or Cloudflare keys in chat, and never commit secrets. Keep `cloudflare-worker.js` free of open SSRF proxies.

## 6. Local Preview & Validation
```bash
# Local server (zero deps)
python -m http.server 8000 --directory .

# Quick JS / Worker syntax checks
node --check app.js map.js qr.js qr-export-3d.js track.js admin.js metrika.js
node --input-type=module --check < cloudflare-worker.js
python -m py_compile tools/build_track_3mf.py
```

## 7. Open Reminders
- `config.js` still has placeholder `TELEGRAM_CONTACT: "@your_friend_telegram"`.
- After editing `cloudflare-worker.js`, redeploy manually in Cloudflare Quick Edit → Deploy.
- Enable GitHub 2FA on `trytof1y` before **Feb 4, 2027**.
