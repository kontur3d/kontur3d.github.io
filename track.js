/**
 * Конструктор объёмных обложек треков Trackkontur.
 * Поддерживает автоподгрузку Spotify (oEmbed через воркер),
 * поиск обложек 600×600 через открытый iTunes Search API,
 * ручную загрузку фото, 4 стиля (Обложка / Spotify / Яндекс Музыка / Обычный),
 * встроенный QR-код на трек (vendor/qrcode.min.js) и живой 2D/3D предпросмотр.
 */
(function () {
  const cfg = window.SHOP_CONFIG || {};
  const workerUrl = String(cfg.TELEGRAM_WORKER_URL || "").trim();
  const isWorkerConfigured = /^https?:\/\//i.test(workerUrl);
  const currency = cfg.CURRENCY || "₽";
  const pageLoadedAt = Date.now();
  let lastOrderSentAt = 0;

  if (window.qrcode && window.qrcode.stringToBytesFuncs && window.qrcode.stringToBytesFuncs["UTF-8"]) {
    window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs["UTF-8"];
  }

  // Branding
  if (cfg.SHOP_NAME) {
    document.querySelectorAll("[data-shop-name]").forEach((el) => { el.textContent = cfg.SHOP_NAME; });
  }
  if (cfg.SHOP_CITY) {
    document.querySelectorAll("[data-shop-city]").forEach((el) => { el.textContent = cfg.SHOP_CITY; });
  }
  const yearEl = document.getElementById("currentYear");
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());
  const footerTg = document.getElementById("footerTelegram");
  if (footerTg && cfg.TELEGRAM_CONTACT && !cfg.TELEGRAM_CONTACT.includes("your_friend")) {
    const handle = cfg.TELEGRAM_CONTACT.replace(/^@/, "");
    footerTg.innerHTML = `Telegram: <a href="https://t.me/${encodeURIComponent(handle)}" target="_blank" rel="noopener">@${escapeHtml(handle)}</a>`;
  }

  // Mobile menu
  const menuToggle = document.getElementById("menuToggle");
  const mobileMenu = document.getElementById("mobileMenu");
  if (menuToggle && mobileMenu) {
    menuToggle.addEventListener("click", () => {
      const open = mobileMenu.classList.toggle("open");
      menuToggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
    mobileMenu.querySelectorAll("a").forEach((a) => {
      a.addEventListener("click", () => {
        mobileMenu.classList.remove("open");
        menuToggle.setAttribute("aria-expanded", "false");
      });
    });
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showAlert(el, type, text) {
    if (!el) return;
    el.className = `alert show alert-${type}`;
    el.textContent = text;
  }

  function hideAlert(el) {
    if (!el) return;
    el.className = "alert";
    el.textContent = "";
  }

  // =========================================================
  // CONFIG & STATE
  // =========================================================
  let trackCfg = {
    tool_name: "Trackkontur",
    player_width_cm: 12,
    player_base_price: 1190,
    sizes: [
      { label: "10×10 см", cm: 10, price: 790 },
      { label: "12×12 см", cm: 12, price: 990 },
      { label: "15×15 см", cm: 15, price: 1390 },
      { label: "20×20 см", cm: 20, price: 1990 }
    ],
    styles: [
      { id: "cover", label: "Просто обложка", extra: 0 },
      { id: "spotify", label: "Spotify", extra: 200 },
      { id: "yandex", label: "Яндекс Музыка", extra: 200 },
      { id: "classic", label: "Обычный плеер", extra: 150 }
    ],
    mount_options: [
      { id: "flat", label: "Плоская табличка", extra: 0 },
      { id: "stand", label: "С подставкой", extra: 250 },
      { id: "holes", label: "С отверстиями", extra: 100 },
      { id: "magnet", label: "С магнитами", extra: 200 }
    ],
    qr_extra: 150,
    summary_note: "Точную стоимость (с учётом оформления, цвета и доставки) уточним после обработки заявки."
  };

  // Effective QR state: QR is only allowed on player styles, never on "Просто обложка"
  function isQrActive() {
    return activeStyle?.id !== "cover" && Boolean(includeQr);
  }

  // Compute true physical dimensions (W×H cm) from actual SVG viewBox height
  function getMeasuredDimensions() {
    const styleId = activeStyle?.id || "spotify";
    const fmt = (n) => Number(n.toFixed(1)).toLocaleString("ru-RU", { maximumFractionDigits: 1 });
    if (styleId === "cover") {
      const sideCm = Math.max(5, Number(selectedSize?.cm) || 12);
      return {
        wCm: sideCm,
        hCm: sideCm,
        label: `${fmt(sideCm)}×${fmt(sideCm)} см`
      };
    }
    const baseW = Math.max(8, Number(trackCfg.player_width_cm) || 12);
    const isYandex = styleId === "yandex";
    const svgH = isQrActive() ? (isYandex ? 660 : 636) : (isYandex ? 616 : 576);
    const hCm = baseW * (svgH / 360);
    return {
      wCm: baseW,
      hCm,
      label: `${fmt(baseW)}×${fmt(hCm)} см`
    };
  }

  let activeStyle = trackCfg.styles[1]; // spotify default so preview looks rich immediately
  let activeView = "2d";
  let selectedSize = trackCfg.sizes[1] || trackCfg.sizes[0];
  let selectedMount = trackCfg.mount_options[0];
  let includeQr = false;
  let baseColor = { name: "Чёрный", hex: "#161716" };
  let textColor = { name: "Белый", hex: "#f4f1ea" };
  let coverDataUrl = ""; // uploaded resized JPEG data URL (safe for canvas & Telegram)
  let coverUrl = ""; // remote https image URL
  let coverImageEl = null; // loaded HTMLImageElement for 3D canvas

  // Default tasteful vinyl placeholder artwork
  function buildDefaultCoverSvg() {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#193b2d"/>
          <stop offset="55%" stop-color="#0f231b"/>
          <stop offset="100%" stop-color="#4e1620"/>
        </linearGradient>
      </defs>
      <rect width="400" height="400" fill="url(#g)"/>
      <circle cx="200" cy="200" r="134" fill="#121413" stroke="#c9a45c" stroke-opacity="0.4" stroke-width="2"/>
      <circle cx="200" cy="200" r="102" fill="none" stroke="#efeae0" stroke-opacity="0.12" stroke-width="1"/>
      <circle cx="200" cy="200" r="76" fill="none" stroke="#efeae0" stroke-opacity="0.12" stroke-width="1"/>
      <circle cx="200" cy="200" r="46" fill="#9e1f30"/>
      <circle cx="200" cy="200" r="10" fill="#121413"/>
    </svg>`;
  }

  function getActiveCoverSrc() {
    if (coverDataUrl) return coverDataUrl;
    if (coverUrl) return coverUrl;
    return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(buildDefaultCoverSvg());
  }

  function refreshCoverImageEl() {
    const src = getActiveCoverSrc();
    const img = new Image();
    if (/^https?:\/\//i.test(src)) img.crossOrigin = "anonymous";
    img.onload = () => {
      coverImageEl = img;
      if (activeView === "3d") renderTrack3D();
    };
    img.onerror = () => {
      coverImageEl = null;
    };
    img.src = src;
  }

  function parseDurationSeconds(str) {
    const m = String(str || "").trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return 210;
    return Math.max(10, Number(m[1]) * 60 + Number(m[2]));
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.round(sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  function computeQrMatrix(text) {
    if (!text || typeof window.qrcode !== "function") return null;
    try {
      const qr = window.qrcode(0, "M");
      qr.addData(text);
      qr.make();
      const count = qr.getModuleCount();
      const cells = [];
      for (let r = 0; r < count; r++) {
        const row = [];
        for (let c = 0; c < count; c++) row.push(qr.isDark(r, c));
        cells.push(row);
      }
      return { count, cells };
    } catch (_) {
      return null;
    }
  }

  function qrPathMarkup(matrix, x0, y0, sizePx, fgHex, bgHex) {
    if (!matrix) return "";
    const n = matrix.count;
    const cell = sizePx / (n + 2);
    let d = "";
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!matrix.cells[r][c]) continue;
        const x = (x0 + (c + 1) * cell).toFixed(2);
        const y = (y0 + (r + 1) * cell).toFixed(2);
        d += `M${x},${y}h${cell.toFixed(2)}v${cell.toFixed(2)}h-${cell.toFixed(2)}z`;
      }
    }
    return `<rect x="${x0}" y="${y0}" width="${sizePx}" height="${sizePx}" rx="4" fill="${escapeHtml(bgHex)}"/><path d="${d}" fill="${escapeHtml(fgHex)}"/>`;
  }

  function getStyleAccent(styleId) {
    if (styleId === "spotify") return "#1ed760";
    if (styleId === "yandex") return "#ffe000";
    return "#c9a45c";
  }

  function buildTrackCardSvg(opts = {}) {
    const styleId = activeStyle?.id || "spotify";
    const title = String(document.getElementById("trackTitleInput")?.value || "Любимый трек").trim();
    const artist = String(document.getElementById("trackArtistInput")?.value || "Исполнитель").trim();
    const link = String(document.getElementById("trackLinkInput")?.value || "").trim();
    const durStr = String(document.getElementById("trackDurationInput")?.value || "3:30").trim();
    const totalSec = parseDurationSeconds(durStr);
    const pct = Math.max(0, Math.min(100, Number(document.getElementById("trackProgressRange")?.value) || 37));
    const curSec = (totalSec * pct) / 100;
    const bg = baseColor.hex;
    const fg = textColor.hex;
    const accent = getStyleAccent(styleId);
    const qrPayload = link || `${artist} — ${title}`;
    const qrMatrix = isQrActive() ? computeQrMatrix(qrPayload) : null;
    const embedCover = opts.omitExternalCover ? (coverDataUrl || "") : getActiveCoverSrc();

    const clipTitle = title.length > 22 ? title.slice(0, 21) + "…" : title;
    const clipArtist = artist.length > 27 ? artist.slice(0, 26) + "…" : artist;

    if (styleId === "cover") {
      const w = 360;
      const h = 360;
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
        <defs><clipPath id="covClip"><rect x="24" y="24" width="312" height="312" rx="14"/></clipPath></defs>
        <rect width="${w}" height="${h}" rx="22" fill="${escapeHtml(bg)}"/>
        ${embedCover ? `<image href="${escapeHtml(embedCover)}" x="24" y="24" width="312" height="312" preserveAspectRatio="xMidYMid slice" clip-path="url(#covClip)"/>` : `<rect x="24" y="24" width="312" height="312" rx="14" fill="#232826"/>`}
        <rect x="24" y="24" width="312" height="312" rx="14" fill="none" stroke="${escapeHtml(fg)}" stroke-opacity="0.14" stroke-width="1"/>
      </svg>`;
    }

    // Authentic mobile player proportions matched to real Yandex Music & Spotify screenshots
    const w = 360;
    const isYandex = styleId === "yandex";
    const isSpotify = styleId === "spotify";
    const h = qrMatrix ? (isYandex ? 660 : 636) : (isYandex ? 616 : 576);
    const covX = isYandex ? 30 : 24;
    const covY = styleId === "classic" ? 42 : 58;
    const covSize = isYandex ? 300 : 312;
    const covRx = isYandex ? 16 : (isSpotify ? 10 : 14);
    const mountId = selectedMount?.id || "flat";
    const holesSvg = mountId === "holes"
      ? `<circle cx="28" cy="24" r="6.5" fill="#d8d2c6" stroke="#8a8275" stroke-width="1.2"/><circle cx="332" cy="24" r="6.5" fill="#d8d2c6" stroke="#8a8275" stroke-width="1.2"/>`
      : mountId === "magnet"
        ? `<g fill="none" stroke="${escapeHtml(fg)}" stroke-opacity="0.32" stroke-width="1.2" stroke-dasharray="4 3"><circle cx="42" cy="36" r="10"/><circle cx="318" cy="36" r="10"/><circle cx="42" cy="${h - 32}" r="10"/><circle cx="318" cy="${h - 32}" r="10"/></g>`
        : "";

    const titleY = covY + covSize + (isYandex ? 40 : 38);
    const artistY = titleY + 21;
    const barX = 24;
    const barW = 312;
    const barY = artistY + (isYandex ? 28 : 26);
    const barH = styleId === "classic" ? 5 : 3.5;
    const fillW = Math.max(8, Math.round((barW * pct) / 100));
    const timeY = barY + 19;
    const ctrlY = timeY + (isYandex ? 42 : 40);

    // Top mobile app chrome
    let topChromeSvg = "";
    if (isSpotify) {
      // Exact Spotify mobile top bar: minimize rect icon | center label | •••
      topChromeSvg = `
        <g stroke="${escapeHtml(fg)}" stroke-opacity="0.88" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none">
          <rect x="24" y="21" width="17" height="17" rx="3"/>
          <line x1="33" y1="21" x2="33" y2="38"/>
          <polyline points="30.5,27 27.5,29.5 30.5,32"/>
        </g>
        <text x="180" y="34" text-anchor="middle" fill="${escapeHtml(fg)}" font-family="Inter, Arial, sans-serif" font-weight="600" font-size="11.5">${escapeHtml(clipArtist)}</text>
        <circle cx="318" cy="30" r="1.8" fill="${escapeHtml(fg)}" fill-opacity="0.88"/>
        <circle cx="325" cy="30" r="1.8" fill="${escapeHtml(fg)}" fill-opacity="0.88"/>
        <circle cx="332" cy="30" r="1.8" fill="${escapeHtml(fg)}" fill-opacity="0.88"/>
      `;
    } else if (isYandex) {
      // Exact Yandex Music mobile top bar: chevron down | Моя волна | cast + queue
      topChromeSvg = `
        <path d="M24 27 L31 34 L38 27" fill="none" stroke="${escapeHtml(fg)}" stroke-opacity="0.86" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        <text x="180" y="34" text-anchor="middle" fill="${escapeHtml(fg)}" font-family="Inter, Arial, sans-serif" font-weight="600" font-size="12">Моя волна</text>
        <g stroke="${escapeHtml(fg)}" stroke-opacity="0.82" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none">
          <rect x="282" y="22" width="15" height="11" rx="2"/>
          <line x1="286" y1="36" x2="293" y2="36"/>
          <line x1="316" y1="24" x2="334" y2="24"/>
          <line x1="316" y1="30" x2="334" y2="30"/>
          <line x1="316" y1="36" x2="328" y2="36"/>
        </g>
      `;
    } else {
      topChromeSvg = `
        <rect x="158" y="18" width="44" height="4.5" rx="2.25" fill="${escapeHtml(fg)}" fill-opacity="0.28"/>
      `;
    }

    // Track info row (Yandex has circular artist avatar + share + ⋮; Spotify has green check circle)
    let trackRowSvg = "";
    if (isYandex) {
      const avCx = 46;
      const avCy = titleY + 3;
      const tAttr = clipTitle.length > 16 ? ` textLength="165" lengthAdjust="spacingAndGlyphs"` : "";
      trackRowSvg = `
        <circle cx="${avCx}" cy="${avCy}" r="22" fill="#b81616"/>
        <text x="78" y="${titleY}" fill="${escapeHtml(fg)}" font-family="Inter, Arial, sans-serif" font-weight="700" font-size="18.5"${tAttr}>${escapeHtml(clipTitle)}</text>
        <text x="78" y="${artistY}" fill="${escapeHtml(fg)}" fill-opacity="0.68" font-family="Inter, Arial, sans-serif" font-weight="400" font-size="14">${escapeHtml(clipArtist)}</text>
        <!-- Share + vertical 3 dots -->
        <g stroke="${escapeHtml(fg)}" stroke-opacity="0.82" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none">
          <path d="M298 ${titleY - 4} V${titleY + 7} M293 ${titleY + 1} L298 ${titleY - 4} L303 ${titleY + 1}"/>
          <path d="M290 ${titleY + 5} V${titleY + 12} H306 V${titleY + 5}"/>
        </g>
        <circle cx="328" cy="${titleY - 3}" r="1.9" fill="${escapeHtml(fg)}" fill-opacity="0.82"/>
        <circle cx="328" cy="${titleY + 4}" r="1.9" fill="${escapeHtml(fg)}" fill-opacity="0.82"/>
        <circle cx="328" cy="${titleY + 11}" r="1.9" fill="${escapeHtml(fg)}" fill-opacity="0.82"/>
      `;
    } else if (isSpotify) {
      const tAttr = clipTitle.length > 19 ? ` textLength="256" lengthAdjust="spacingAndGlyphs"` : "";
      trackRowSvg = `
        <text x="24" y="${titleY}" fill="${escapeHtml(fg)}" font-family="Inter, Arial, sans-serif" font-weight="700" font-size="20"${tAttr}>${escapeHtml(clipTitle)}</text>
        <text x="24" y="${artistY}" fill="${escapeHtml(fg)}" fill-opacity="0.72" font-family="Inter, Arial, sans-serif" font-weight="400" font-size="14.5">${escapeHtml(clipArtist)}</text>
        <circle cx="322" cy="${titleY + 4}" r="12.5" fill="${accent}"/>
        <polyline points="316,${titleY + 4} 320.2,${titleY + 8.5} 328.5,${titleY - 0.5}" fill="none" stroke="#121412" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
      `;
    } else {
      const tAttr = clipTitle.length > 19 ? ` textLength="256" lengthAdjust="spacingAndGlyphs"` : "";
      trackRowSvg = `
        <text x="24" y="${titleY}" fill="${escapeHtml(fg)}" font-family="Inter, Arial, sans-serif" font-weight="700" font-size="20"${tAttr}>${escapeHtml(clipTitle)}</text>
        <text x="24" y="${artistY}" fill="${escapeHtml(fg)}" fill-opacity="0.72" font-family="Inter, Arial, sans-serif" font-weight="400" font-size="14.5">${escapeHtml(clipArtist)}</text>
        <circle cx="322" cy="${titleY + 4}" r="12" fill="${escapeHtml(fg)}" fill-opacity="0.14"/>
        <circle cx="317" cy="${titleY + 4}" r="1.6" fill="${escapeHtml(fg)}"/>
        <circle cx="322" cy="${titleY + 4}" r="1.6" fill="${escapeHtml(fg)}"/>
        <circle cx="327" cy="${titleY + 4}" r="1.6" fill="${escapeHtml(fg)}"/>
      `;
    }

    // Mobile transport controls matched to real screenshots
    let controlsSvg = "";
    if (isSpotify) {
      // Exact Spotify mobile: white Shuffle | Prev | big white Pause | Next | green Repeat + dot
      controlsSvg = `
        <g stroke="${escapeHtml(fg)}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none">
          <path d="M26 ${ctrlY - 6} H34 L46 ${ctrlY + 6} H54"/>
          <path d="M26 ${ctrlY + 6} H34 L38 ${ctrlY + 2}"/>
          <path d="M42 ${ctrlY - 2} L46 ${ctrlY - 6} H54"/>
          <polyline points="51,${ctrlY - 9} 54,${ctrlY - 6} 51,${ctrlY - 3}"/>
          <polyline points="51,${ctrlY + 3} 54,${ctrlY + 6} 51,${ctrlY + 9}"/>
        </g>
        <rect x="96" y="${ctrlY - 10}" width="3.4" height="20" rx="1" fill="${escapeHtml(fg)}"/>
        <polygon points="118,${ctrlY - 10} 101,${ctrlY} 118,${ctrlY + 10}" fill="${escapeHtml(fg)}"/>
        <circle cx="180" cy="${ctrlY}" r="27" fill="${escapeHtml(fg)}"/>
        <rect x="171" y="${ctrlY - 10}" width="5.5" height="20" rx="1.6" fill="${escapeHtml(bg)}"/>
        <rect x="183.5" y="${ctrlY - 10}" width="5.5" height="20" rx="1.6" fill="${escapeHtml(bg)}"/>
        <polygon points="242,${ctrlY - 10} 259,${ctrlY} 242,${ctrlY + 10}" fill="${escapeHtml(fg)}"/>
        <rect x="260.6" y="${ctrlY - 10}" width="3.4" height="20" rx="1" fill="${escapeHtml(fg)}"/>
        <g stroke="${accent}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none">
          <path d="M306 ${ctrlY - 2} V${ctrlY - 5} A3 3 0 0 1 309 ${ctrlY - 8} H328"/>
          <polyline points="325,${ctrlY - 11} 328,${ctrlY - 8} 325,${ctrlY - 5}"/>
          <path d="M330 ${ctrlY + 2} V${ctrlY + 5} A3 3 0 0 1 327 ${ctrlY + 8} H308"/>
          <polyline points="311,${ctrlY + 5} 308,${ctrlY + 8} 311,${ctrlY + 11}"/>
        </g>
        <circle cx="318" cy="${ctrlY + 15}" r="1.9" fill="${accent}"/>
      `;
    } else if (isYandex) {
      // Exact Yandex Music mobile: crossed-heart (dislike) | Prev | big yellow Play | Next | outlined Heart
      controlsSvg = `
        <!-- Dislike (crossed heart) -->
        <g stroke="${escapeHtml(fg)}" stroke-opacity="0.72" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none">
          <path d="M40 ${ctrlY + 8} C40 ${ctrlY + 8} 31 ${ctrlY + 2} 31 ${ctrlY - 3} C31 ${ctrlY - 6} 33.4 ${ctrlY - 8} 36 ${ctrlY - 8} C37.8 ${ctrlY - 8} 39.2 ${ctrlY - 7} 40 ${ctrlY - 5.6} C40.8 ${ctrlY - 7} 42.2 ${ctrlY - 8} 44 ${ctrlY - 8} C46.6 ${ctrlY - 8} 49 ${ctrlY - 6} 49 ${ctrlY - 3} C49 ${ctrlY + 2} 40 ${ctrlY + 8} 40 ${ctrlY + 8} Z"/>
          <line x1="30" y1="${ctrlY - 8}" x2="50" y2="${ctrlY + 9}"/>
        </g>
        <rect x="97" y="${ctrlY - 10}" width="3.2" height="20" rx="1" fill="${escapeHtml(fg)}"/>
        <polygon points="118,${ctrlY - 10} 102,${ctrlY} 118,${ctrlY + 10}" fill="${escapeHtml(fg)}"/>
        <!-- Big yellow circular Play button -->
        <circle cx="180" cy="${ctrlY}" r="29" fill="${accent}"/>
        <polygon points="173,${ctrlY - 11} 194,${ctrlY} 173,${ctrlY + 11}" fill="#161716"/>
        <polygon points="242,${ctrlY - 10} 258,${ctrlY} 242,${ctrlY + 10}" fill="${escapeHtml(fg)}"/>
        <rect x="260" y="${ctrlY - 10}" width="3.2" height="20" rx="1" fill="${escapeHtml(fg)}"/>
        <!-- Outlined Heart -->
        <path d="M320 ${ctrlY + 8} C320 ${ctrlY + 8} 310 ${ctrlY + 2} 310 ${ctrlY - 3} C310 ${ctrlY - 6.2} 312.6 ${ctrlY - 8.5} 315.6 ${ctrlY - 8.5} C317.6 ${ctrlY - 8.5} 319.1 ${ctrlY - 7.3} 320 ${ctrlY - 5.7} C320.9 ${ctrlY - 7.3} 322.4 ${ctrlY - 8.5} 324.4 ${ctrlY - 8.5} C327.4 ${ctrlY - 8.5} 330 ${ctrlY - 6.2} 330 ${ctrlY - 3} C330 ${ctrlY + 2} 320 ${ctrlY + 8} 320 ${ctrlY + 8} Z" fill="none" stroke="${escapeHtml(fg)}" stroke-opacity="0.82" stroke-width="1.8" stroke-linejoin="round"/>
      `;
    } else {
      controlsSvg = `
        <polygon points="112,${ctrlY - 11} 95,${ctrlY} 112,${ctrlY + 11}" fill="${escapeHtml(fg)}"/>
        <polygon points="97,${ctrlY - 11} 80,${ctrlY} 97,${ctrlY + 11}" fill="${escapeHtml(fg)}"/>
        <rect x="167" y="${ctrlY - 16}" width="8" height="32" rx="2.5" fill="${escapeHtml(fg)}"/>
        <rect x="185" y="${ctrlY - 16}" width="8" height="32" rx="2.5" fill="${escapeHtml(fg)}"/>
        <polygon points="248,${ctrlY - 11} 265,${ctrlY} 248,${ctrlY + 11}" fill="${escapeHtml(fg)}"/>
        <polygon points="263,${ctrlY - 11} 280,${ctrlY} 263,${ctrlY + 11}" fill="${escapeHtml(fg)}"/>
      `;
    }

    // Bottom section: real Yandex pill buttons / real Spotify bottom row / QR footer
    let bottomSvg = "";
    if (qrMatrix) {
      const qrY = isYandex ? 580 : 558;
      const lineY = qrY - 10;
      const hintLabel = isSpotify
        ? "ОТКРЫТЬ В SPOTIFY"
        : isYandex
          ? "ОТКРЫТЬ В ЯНДЕКС МУЗЫКЕ"
          : "СКАНИРОВАТЬ ТРЕК";
      bottomSvg = `
        <line x1="24" y1="${lineY}" x2="336" y2="${lineY}" stroke="${escapeHtml(fg)}" stroke-opacity="0.14" stroke-width="1"/>
        ${qrPathMarkup(qrMatrix, 274, qrY, 62, "#141514", "#f6f3ed")}
        <text x="24" y="${qrY + 26}" fill="${escapeHtml(fg)}" font-family="Inter, Arial, sans-serif" font-weight="600" font-size="11">${escapeHtml(hintLabel)}</text>
        <text x="24" y="${qrY + 44}" fill="${escapeHtml(fg)}" fill-opacity="0.58" font-family="JetBrains Mono, monospace" font-size="9">Наведите камеру телефона</text>
      `;
    } else if (isYandex) {
      // Exact 3 dark rounded pill buttons from Yandex Music screenshot: Repeat | Lyrics | Download
      const py = 552;
      bottomSvg = `
        <g>
          <rect x="24" y="${py}" width="74" height="38" rx="19" fill="${escapeHtml(fg)}" fill-opacity="0.1"/>
          <g stroke="${escapeHtml(fg)}" stroke-opacity="0.72" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none">
            <path d="M53 ${py + 17} V${py + 15} H69"/>
            <polyline points="66,${py + 12} 69,${py + 15} 66,${py + 18}"/>
            <path d="M69 ${py + 21} V${py + 23} H53"/>
            <polyline points="56,${py + 20} 53,${py + 23} 56,${py + 26}"/>
          </g>
          <rect x="143" y="${py}" width="74" height="38" rx="19" fill="${escapeHtml(fg)}" fill-opacity="0.1"/>
          <g stroke="${escapeHtml(fg)}" stroke-opacity="0.72" stroke-width="1.6" stroke-linecap="round">
            <line x1="171" y1="${py + 14}" x2="180" y2="${py + 14}"/>
            <line x1="175.5" y1="${py + 14}" x2="175.5" y2="${py + 24}"/>
            <line x1="183" y1="${py + 16}" x2="190" y2="${py + 16}"/>
            <line x1="183" y1="${py + 20}" x2="190" y2="${py + 20}"/>
            <line x1="183" y1="${py + 24}" x2="188" y2="${py + 24}"/>
          </g>
          <rect x="262" y="${py}" width="74" height="38" rx="19" fill="${escapeHtml(fg)}" fill-opacity="0.1"/>
          <g stroke="${escapeHtml(fg)}" stroke-opacity="0.72" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none">
            <line x1="299" y1="${py + 12}" x2="299" y2="${py + 23}"/>
            <polyline points="294,${py + 19} 299,${py + 24} 304,${py + 19}"/>
            <line x1="292" y1="${py + 27}" x2="306" y2="${py + 27}"/>
          </g>
        </g>
      `;
    } else if (isSpotify) {
      // Exact Spotify mobile bottom row: green device dot + share + queue
      bottomSvg = `
        <g>
          <circle cx="30" cy="548" r="3" fill="${accent}"/>
          <text x="40" y="551.5" fill="${accent}" font-family="Inter, Arial, sans-serif" font-weight="600" font-size="9.5">Spotify</text>
          <g stroke="${escapeHtml(fg)}" stroke-opacity="0.78" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none">
            <path d="M292 541 V551 M288 545 L292 541 L296 545"/>
            <path d="M285 549 V554.5 H299 V549"/>
            <line x1="316" y1="543" x2="334" y2="543"/>
            <line x1="316" y1="548.5" x2="334" y2="548.5"/>
            <line x1="316" y1="554" x2="328" y2="554"/>
          </g>
        </g>
      `;
    } else {
      bottomSvg = `
        <g fill="${escapeHtml(fg)}" fill-opacity="0.6">
          <polygon points="30,547 35,547 39,543 39,555 35,551 30,551"/>
          <polygon points="315,547 320,547 324,543 324,555 320,551 315,551"/>
          <path d="M328 544 a6 6 0 0 1 0 10" stroke="${escapeHtml(fg)}" stroke-opacity="0.6" stroke-width="1.6" fill="none" stroke-linecap="round"/>
        </g>
        <rect x="48" y="547" width="258" height="4" rx="2" fill="${escapeHtml(fg)}" fill-opacity="0.22"/>
        <rect x="48" y="547" width="168" height="4" rx="2" fill="${escapeHtml(fg)}" fill-opacity="0.82"/>
        <circle cx="216" cy="549" r="5" fill="${escapeHtml(fg)}"/>
      `;
    }

    // Both Yandex & Spotify screenshots use clean white progress bar & total duration on right!
    const rightTimeStr = formatTime(totalSec);

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
      <defs><clipPath id="covClip2"><rect x="${covX}" y="${covY}" width="${covSize}" height="${covSize}" rx="${covRx}"/></clipPath></defs>
      <rect width="${w}" height="${h}" rx="28" fill="${escapeHtml(bg)}"/>
      <rect x="6" y="6" width="${w - 12}" height="${h - 12}" rx="23" fill="none" stroke="${escapeHtml(fg)}" stroke-opacity="0.22" stroke-width="1.5"/>
      ${holesSvg}
      ${topChromeSvg}
      ${embedCover ? `<image href="${escapeHtml(embedCover)}" x="${covX}" y="${covY}" width="${covSize}" height="${covSize}" preserveAspectRatio="xMidYMid slice" clip-path="url(#covClip2)"/>` : `<rect x="${covX}" y="${covY}" width="${covSize}" height="${covSize}" rx="${covRx}" fill="#232826"/>`}
      <rect x="${covX - 2}" y="${covY - 2}" width="${covSize + 4}" height="${covSize + 4}" rx="${covRx + 2}" fill="none" stroke="${escapeHtml(fg)}" stroke-opacity="0.24" stroke-width="2"/>
      ${trackRowSvg}
      <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="${barH / 2}" fill="${escapeHtml(fg)}" fill-opacity="0.24"/>
      <rect x="${barX}" y="${barY}" width="${fillW}" height="${barH}" rx="${barH / 2}" fill="${escapeHtml(fg)}"/>
      <circle cx="${barX + fillW}" cy="${barY + barH / 2}" r="5.8" fill="${escapeHtml(fg)}"/>
      <text x="${barX}" y="${timeY}" fill="${escapeHtml(fg)}" fill-opacity="0.62" font-family="JetBrains Mono, monospace" font-size="10">${escapeHtml(formatTime(curSec))}</text>
      <text x="${barX + barW}" y="${timeY}" text-anchor="end" fill="${escapeHtml(fg)}" fill-opacity="0.62" font-family="JetBrains Mono, monospace" font-size="10">${escapeHtml(rightTimeStr)}</text>
      ${controlsSvg}
      ${bottomSvg}
    </svg>`;
  }

  // Isometric 3D extruded plaque preview on <canvas>
  function hexToRgb(hex) {
    const clean = String(hex || "").replace("#", "").trim();
    if (clean.length === 3) {
      return [parseInt(clean[0] + clean[0], 16), parseInt(clean[1] + clean[1], 16), parseInt(clean[2] + clean[2], 16)];
    }
    if (clean.length !== 6) return [40, 40, 40];
    return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
  }
  function shadeHex(hex, f) {
    const [r, g, b] = hexToRgb(hex);
    const c = (v) => Math.max(0, Math.min(255, Math.round(v)));
    return `rgb(${c(r * f)}, ${c(g * f)}, ${c(b * f)})`;
  }

  function renderTrack3D() {
    const canvas = document.getElementById("trackPreview3d");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Calm studio matte workbench background (looks like real photo lighting, not app mockup)
    const bgGrad = ctx.createRadialGradient(w * 0.48, h * 0.36, 40, w * 0.5, h * 0.55, w * 0.68);
    bgGrad.addColorStop(0, "#2b322e");
    bgGrad.addColorStop(1, "#141917");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle build-plate reference grid under the print
    ctx.save();
    ctx.strokeStyle = "rgba(239, 234, 224, 0.045)";
    ctx.lineWidth = 1;
    for (let gx = 40; gx < w; gx += 38) {
      ctx.beginPath(); ctx.moveTo(gx, h - 110); ctx.lineTo(gx + (gx - w / 2) * 0.45, h); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(0, h - 72); ctx.lineTo(w, h - 72); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, h - 36); ctx.lineTo(w, h - 36); ctx.stroke();
    ctx.restore();

    const styleId = activeStyle?.id || "spotify";
    const mountId = selectedMount?.id || "flat";
    const cardW = 266;
    const cardH = styleId === "cover" ? (includeQr ? 328 : 266) : (includeQr ? 448 : 402);
    const hasStand = mountId === "stand";
    const cx = w / 2 - 14;
    const cy = h / 2 - (hasStand ? 22 : 10);
    const depthX = 28;
    const depthY = 14;
    const layerCount = 16; // visible FDM 0.2 mm layer lines along the edge!

    const applyIsoTransform = (offsetX = 0, offsetY = 0) => {
      ctx.translate(cx + offsetX, cy + offsetY);
      ctx.transform(0.93, 0.125, -0.16, 0.89, 0, 0);
    };

    // Helper: draw extruded raised relief primitive (simulates +1.2 mm 3D printed relief!)
    const drawExtrudedRect = (x, y, rw, rh, rr, topCol, steps = 4) => {
      for (let i = steps; i >= 1; i--) {
        ctx.fillStyle = shadeHex(topCol, 0.56 + (1 - i / steps) * 0.16);
        roundRectPath(ctx, x + i * 0.9, y + i * 0.55, rw, rh, rr);
        ctx.fill();
      }
      ctx.fillStyle = topCol;
      roundRectPath(ctx, x, y, rw, rh, rr);
      ctx.fill();
    };
    const drawExtrudedCircle = (ox, oy, rad, topCol, steps = 4) => {
      for (let i = steps; i >= 1; i--) {
        ctx.fillStyle = shadeHex(topCol, 0.55 + (1 - i / steps) * 0.18);
        ctx.beginPath(); ctx.arc(ox + i * 0.9, oy + i * 0.55, rad, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = topCol;
      ctx.beginPath(); ctx.arc(ox, oy, rad, 0, Math.PI * 2); ctx.fill();
    };

    // Real 3D-printed desk stand slot underneath when "С подставкой" is selected
    if (hasStand) {
      const standY = cy + cardH * 0.44 + 8;
      for (let s = 12; s >= 1; s--) {
        ctx.save();
        ctx.translate(cx + s * 1.4 + 6, standY + s * 1.1);
        ctx.transform(0.95, 0.125, -0.35, 0.48, 0, 0);
        ctx.fillStyle = s % 2 === 0 ? shadeHex(baseColor.hex, 0.5) : shadeHex(baseColor.hex, 0.42);
        roundRectPath(ctx, -cardW * 0.54, -22, cardW * 1.08, 60, 10);
        ctx.fill();
        ctx.restore();
      }
      ctx.save();
      ctx.translate(cx + 6, standY);
      ctx.transform(0.95, 0.125, -0.35, 0.48, 0, 0);
      ctx.fillStyle = shadeHex(baseColor.hex, 0.84);
      roundRectPath(ctx, -cardW * 0.54, -22, cardW * 1.08, 60, 10);
      ctx.fill();
      ctx.fillStyle = "rgba(0,0,0,0.45)";
      roundRectPath(ctx, -cardW * 0.48, -6, cardW * 0.96, 12, 3);
      ctx.fill();
      ctx.restore();
    }

    // Soft cast shadow on table
    ctx.save();
    applyIsoTransform(depthX + 18, depthY + 26);
    ctx.fillStyle = "rgba(0, 0, 0, 0.46)";
    roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, 20);
    ctx.fill();
    ctx.restore();

    // Extruded plaque base WITH subtle alternating FDM horizontal layer lines
    for (let i = layerCount; i >= 1; i--) {
      ctx.save();
      applyIsoTransform((depthX * i) / layerCount, (depthY * i) / layerCount);
      const isBand = i % 2 === 0;
      const baseFactor = 0.46 + (1 - i / layerCount) * 0.22 + (isBand ? 0.04 : -0.02);
      ctx.fillStyle = shadeHex(baseColor.hex, baseFactor);
      roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, 20);
      ctx.fill();
      ctx.restore();
    }

    // Front printed face (matte PLA top surface)
    ctx.save();
    applyIsoTransform(0, 0);
    ctx.fillStyle = baseColor.hex;
    roundRectPath(ctx, -cardW / 2, -cardH / 2, cardW, cardH, 20);
    ctx.fill();

    // Raised outer tactile border rim (+1.0 mm lip around entire plaque)
    ctx.strokeStyle = shadeHex(baseColor.hex, 1.24);
    ctx.lineWidth = 5;
    roundRectPath(ctx, -cardW / 2 + 4, -cardH / 2 + 4, cardW - 8, cardH - 8, 17);
    ctx.stroke();

    // Real corner mounting holes when "С отверстиями" is selected
    if (mountId === "holes") {
      [[-cardW / 2 + 22, -cardH / 2 + 20], [cardW / 2 - 22, -cardH / 2 + 20]].forEach(([hx, hy]) => {
        ctx.fillStyle = "#181d1b";
        ctx.beginPath(); ctx.arc(hx, hy, 6.2, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = shadeHex(baseColor.hex, 0.52);
        ctx.lineWidth = 2;
        ctx.stroke();
      });
    }

    const pad = 18;
    const covSize = cardW - pad * 2;
    const covTop = styleId === "cover" ? -cardH / 2 + pad : -cardH / 2 + 34;

    // Top chrome (raised solid filament text/handle)
    if (styleId === "classic") {
      drawExtrudedRect(-18, -cardH / 2 + 12, 36, 4.5, 2, textColor.hex, 2);
    } else if (styleId === "spotify" || styleId === "yandex") {
      ctx.fillStyle = textColor.hex;
      ctx.font = "700 8.5px Inter, Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(styleId === "spotify" ? "SPOTIFY" : "ЯНДЕКС МУЗЫКА", 0, -cardH / 2 + 22);
    }

    // Recessed cover pocket bezel (shows physical seat where cover print/HueForge sits)
    ctx.fillStyle = shadeHex(baseColor.hex, 0.48);
    roundRectPath(ctx, -covSize / 2 - 3, covTop - 3, covSize + 6, covSize + 6, styleId === "yandex" ? 13 : 10);
    ctx.fill();

    // Cover image
    ctx.save();
    roundRectPath(ctx, -covSize / 2, covTop, covSize, covSize, styleId === "yandex" ? 11 : 8);
    ctx.clip();
    if (coverImageEl) {
      try {
        ctx.drawImage(coverImageEl, -covSize / 2, covTop, covSize, covSize);
      } catch (_) {
        ctx.fillStyle = "#193b2d";
        ctx.fillRect(-covSize / 2, covTop, covSize, covSize);
      }
    } else {
      ctx.fillStyle = "#193b2d";
      ctx.fillRect(-covSize / 2, covTop, covSize, covSize);
    }
    ctx.restore();

    const title = String(document.getElementById("trackTitleInput")?.value || "Любимый трек").trim();
    const artist = String(document.getElementById("trackArtistInput")?.value || "Исполнитель").trim();
    const durStr = String(document.getElementById("trackDurationInput")?.value || "3:30").trim();
    const totalSec = parseDurationSeconds(durStr);
    const pct = Math.max(0, Math.min(100, Number(document.getElementById("trackProgressRange")?.value) || 37));
    const curSec = (totalSec * pct) / 100;
    const remSec = Math.max(0, totalSec - curSec);
    const accent = getStyleAccent(styleId);

    if (styleId !== "cover") {
      const ty = covTop + covSize + 24;
      // Slight raised text shadow simulates real extruded lettering thickness
      ctx.font = "700 14.5px Inter, Arial, sans-serif";
      ctx.textAlign = "left";
      const tShown = title.length > 21 ? title.slice(0, 20) + "…" : title;
      ctx.fillStyle = shadeHex(textColor.hex, 0.55);
      ctx.fillText(tShown, -covSize / 2 + 1.6, ty + 1.1);
      ctx.fillStyle = textColor.hex;
      ctx.fillText(tShown, -covSize / 2, ty);

      ctx.font = "500 11px Inter, Arial, sans-serif";
      const aShown = artist.length > 26 ? artist.slice(0, 25) + "…" : artist;
      ctx.fillStyle = shadeHex(textColor.hex, 0.45);
      ctx.fillText(aShown, -covSize / 2 + 1.1, ty + 16);
      ctx.fillStyle = textColor.hex;
      ctx.fillText(aShown, -covSize / 2, ty + 15);

      // Raised action badge (solid filament disc)
      if (styleId === "spotify") {
        drawExtrudedCircle(covSize / 2 - 10, ty + 3, 9, accent, 3);
        ctx.strokeStyle = "#141614"; ctx.lineWidth = 2; ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(covSize / 2 - 14, ty + 3); ctx.lineTo(covSize / 2 - 11, ty + 6); ctx.lineTo(covSize / 2 - 5.5, ty); ctx.stroke();
      } else if (styleId === "yandex") {
        drawExtrudedCircle(covSize / 2 - 10, ty + 3, 9, accent, 3);
      }

      // Extruded progress bar groove + raised active ridge + raised knob
      const barY = ty + 30;
      const barFill = styleId === "yandex" ? accent : textColor.hex;
      ctx.fillStyle = shadeHex(baseColor.hex, 0.65);
      roundRectPath(ctx, -covSize / 2, barY, covSize, 4.5, 2.2);
      ctx.fill();
      const fw = Math.max(8, (covSize * pct) / 100);
      drawExtrudedRect(-covSize / 2, barY - 0.5, fw, 4.5, 2.2, barFill, 2);
      drawExtrudedCircle(-covSize / 2 + fw, barY + 1.8, 5.2, barFill, 3);

      // Raised timestamps
      ctx.fillStyle = textColor.hex;
      ctx.font = "500 8.5px JetBrains Mono, monospace";
      ctx.textAlign = "left";
      ctx.fillText(formatTime(curSec), -covSize / 2, barY + 16);
      ctx.textAlign = "right";
      ctx.fillText(styleId === "yandex" ? formatTime(totalSec) : `-${formatTime(remSec)}`, covSize / 2, barY + 16);

      // Extruded tactile transport buttons
      const cY = barY + 40;
      if (styleId === "classic") {
        drawExtrudedRect(-11, cY - 12, 7, 24, 2, textColor.hex, 3);
        drawExtrudedRect(4, cY - 12, 7, 24, 2, textColor.hex, 3);
        ctx.fillStyle = textColor.hex;
        ctx.beginPath(); ctx.moveTo(-48, cY - 8); ctx.lineTo(-61, cY); ctx.lineTo(-48, cY + 8); ctx.fill();
        ctx.beginPath(); ctx.moveTo(48, cY - 8); ctx.lineTo(61, cY); ctx.lineTo(48, cY + 8); ctx.fill();
      } else {
        const mainBtnColor = styleId === "yandex" ? accent : textColor.hex;
        const iconDark = styleId === "yandex" ? "#161716" : baseColor.hex;
        drawExtrudedCircle(0, cY, 19, mainBtnColor, 5);
        ctx.fillStyle = iconDark;
        ctx.fillRect(-6, cY - 7.5, 4.2, 15);
        ctx.fillRect(2, cY - 7.5, 4.2, 15);
        ctx.fillStyle = textColor.hex;
        ctx.beginPath(); ctx.moveTo(-42, cY - 8); ctx.lineTo(-55, cY); ctx.lineTo(-42, cY + 8); ctx.fill();
        ctx.beginPath(); ctx.moveTo(42, cY - 8); ctx.lineTo(55, cY); ctx.lineTo(42, cY + 8); ctx.fill();
        drawExtrudedCircle(-84, cY, 4.2, styleId === "spotify" ? accent : textColor.hex, 2);
        drawExtrudedCircle(84, cY, 4.2, textColor.hex, 2);
      }
    }

    // Extruded raised QR pad + 3D raised QR modules
    if (includeQr) {
      const link = String(document.getElementById("trackLinkInput")?.value || "").trim();
      const matrix = computeQrMatrix(link || `${artist} — ${title}`);
      if (matrix) {
        const qs = 48;
        const qx = styleId === "cover" ? -qs / 2 : covSize / 2 - qs;
        const qy = cardH / 2 - qs - 14;
        if (styleId !== "cover") {
          ctx.fillStyle = textColor.hex;
          ctx.font = "700 8.5px Inter, Arial, sans-serif";
          ctx.textAlign = "left";
          ctx.fillText(styleId === "spotify" ? "ОТКРЫТЬ В SPOTIFY" : styleId === "yandex" ? "ЯНДЕКС МУЗЫКА" : "СКАНИРОВАТЬ", -covSize / 2, qy + 22);
        }
        drawExtrudedRect(qx, qy, qs, qs, 4, "#f4f1ea", 3);
        ctx.fillStyle = "#161716";
        const cell = qs / (matrix.count + 2);
        for (let r = 0; r < matrix.count; r++) {
          for (let c = 0; c < matrix.count; c++) {
            if (!matrix.cells[r][c]) continue;
            ctx.fillRect(qx + (c + 1) * cell, qy + (r + 1) * cell, cell, cell);
          }
        }
      }
    }

    ctx.restore();
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function renderPreview() {
    const p2d = document.getElementById("trackPreview2d");
    const p3d = document.getElementById("trackPreview3d");
    const meta = document.getElementById("trackMetaText");
    const qrBadge = document.getElementById("trackQrBadge");
    const timePreview = document.getElementById("trackTimePreview");

    const durStr = String(document.getElementById("trackDurationInput")?.value || "3:30").trim();
    const totalSec = parseDurationSeconds(durStr);
    const pct = Math.max(0, Math.min(100, Number(document.getElementById("trackProgressRange")?.value) || 37));
    if (timePreview) {
      timePreview.textContent = `${formatTime((totalSec * pct) / 100)} / ${formatTime(totalSec)}`;
    }

    if (p2d) {
      p2d.hidden = activeView !== "2d";
      if (activeStyle?.id === "cover") {
        const sizes = Array.isArray(trackCfg.sizes) && trackCfg.sizes.length ? trackCfg.sizes : [{ cm: 12 }];
        const maxCm = Math.max(20, ...sizes.map((s) => Number(s.cm) || 10));
        const curCm = Number(selectedSize?.cm) || 12;
        const widthPx = Math.round(Math.max(210, Math.min(390, 390 * (curCm / maxCm))));
        p2d.style.maxWidth = `${widthPx}px`;
      } else {
        // Players have one standard width; adding QR extends height naturally
        p2d.style.maxWidth = "345px";
      }
      if (activeView === "2d") p2d.innerHTML = buildTrackCardSvg();
    }
    if (p3d) {
      p3d.hidden = activeView !== "3d";
      if (activeView === "3d") renderTrack3D();
    }
    const dim = getMeasuredDimensions();
    const fixedNote = document.getElementById("trackFixedSizeNote");
    const fixedVal = document.getElementById("trackFixedSizeVal");
    const sizeField = document.getElementById("trackSizeField");
    const isCover = activeStyle?.id === "cover";
    if (sizeField) sizeField.hidden = !isCover;
    if (fixedNote) fixedNote.hidden = isCover;
    if (fixedVal) fixedVal.textContent = dim.label;

    const qrToggle = document.getElementById("trackQrToggle");
    if (qrToggle) qrToggle.hidden = isCover;

    if (meta) {
      const colorsCount = isCover ? "вставка-обложка" : (activeStyle?.id === "classic" ? "2 цвета PLA" : "3 цвета PLA");
      const mText = selectedMount?.id === "stand" ? "подставка" : selectedMount?.id === "holes" ? "отверстия Ø4 мм" : selectedMount?.id === "magnet" ? "магниты сзади" : "плоская база";
      meta.textContent = `${dim.label} · база 3 мм + рельеф 1,2 мм · ${colorsCount} · ${mText} · сопло 0,4 мм`;
    }
    if (qrBadge) qrBadge.hidden = !isQrActive();
  }

  // =========================================================
  // TRACK FETCH (Spotify oEmbed via worker + iTunes Search)
  // =========================================================
  const statusEl = document.getElementById("trackFetchStatus");

  document.getElementById("trackLinkForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = String(document.getElementById("trackLinkInput")?.value || "").trim();
    if (!url) return;
    const btn = document.getElementById("trackFetchLinkBtn");
    if (statusEl) statusEl.textContent = "";

    if (/open\.spotify\.com/i.test(url)) {
      if (!isWorkerConfigured) {
        if (statusEl) statusEl.textContent = "Ссылка сохранена. Чтобы автоподгружать Spotify, настройте TELEGRAM_WORKER_URL — пока можно найти обложку поиском ниже.";
        return;
      }
      btn.disabled = true;
      btn.textContent = "Загрузка...";
      try {
        const resp = await fetch(`${workerUrl}?spotify_oembed=${encodeURIComponent(url)}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        if (data.title) {
          const parts = String(data.title).split(" - ");
          const titleEl = document.getElementById("trackTitleInput");
          const artistEl = document.getElementById("trackArtistInput");
          if (titleEl) titleEl.value = parts[0] || data.title;
          if (artistEl && parts[1]) artistEl.value = parts.slice(1).join(" - ");
        }
        if (data.thumbnail_url) {
          coverUrl = data.thumbnail_url;
          coverDataUrl = "";
          refreshCoverImageEl();
        }
        if (statusEl) statusEl.textContent = "Обложка и название подгружены из Spotify.";
        renderPreview();
      } catch (_) {
        if (statusEl) statusEl.textContent = "Не удалось получить Spotify oEmbed (обновите воркер или воспользуйтесь поиском обложки ниже).";
      } finally {
        btn.disabled = false;
        btn.textContent = "Подгрузить";
      }
      return;
    }

    if (/music\.yandex\./i.test(url)) {
      if (statusEl) statusEl.textContent = "Ссылка на Яндекс Музыку сохранена (для заказа и QR). Найдите обложку поиском ниже или загрузите фото.";
      document.getElementById("trackSearchInput")?.focus();
      return;
    }

    if (statusEl) statusEl.textContent = "Ссылка сохранена для заказа и QR-кода. Укажите название и обложку ниже.";
    renderPreview();
  });

  // Free CORS-open iTunes Search API (600×600 album art)
  const searchMenu = document.getElementById("trackSearchResults");
  document.getElementById("trackSearchForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = String(document.getElementById("trackSearchInput")?.value || "").trim();
    if (!q || !searchMenu) return;
    const btn = document.getElementById("trackSearchBtn");
    btn.disabled = true;
    btn.textContent = "Ищем...";
    searchMenu.hidden = false;
    searchMenu.innerHTML = `<div class="order-summary-note" style="padding: 10px 12px;">Поиск обложек...</div>`;
    try {
      const resp = await fetch(`https://itunes.apple.com/search?entity=song&limit=6&term=${encodeURIComponent(q)}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const items = Array.isArray(data.results) ? data.results : [];
      if (!items.length) {
        searchMenu.innerHTML = `<div class="order-summary-note" style="padding: 10px 12px;">Ничего не найдено. Попробуйте загрузить свою обложку.</div>`;
        return;
      }
      searchMenu.innerHTML = items.map((t) => {
        const art = String(t.artworkUrl100 || "").replace("100x100bb", "600x600bb");
        const dur = t.trackTimeMillis ? formatTime(t.trackTimeMillis / 1000) : "3:30";
        return `
          <button type="button" class="color-select-option track-search-opt" role="option"
            data-title="${escapeHtml(t.trackName || "")}"
            data-artist="${escapeHtml(t.artistName || "")}"
            data-art="${escapeHtml(art)}"
            data-dur="${escapeHtml(dur)}">
            <img src="${escapeHtml(t.artworkUrl60 || art)}" alt="" class="track-search-thumb" />
            <span class="track-search-meta">
              <strong>${escapeHtml(t.trackName || "")}</strong>
              <span>${escapeHtml(t.artistName || "")} · ${escapeHtml(dur)}</span>
            </span>
          </button>
        `;
      }).join("");
    } catch (_) {
      searchMenu.innerHTML = `<div class="order-summary-note" style="padding: 10px 12px;">Поиск временно недоступен — загрузите свою обложку вручную.</div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = "Найти";
    }
  });

  searchMenu?.addEventListener("click", (e) => {
    const opt = e.target.closest("[data-art]");
    if (!opt) return;
    const titleEl = document.getElementById("trackTitleInput");
    const artistEl = document.getElementById("trackArtistInput");
    const durEl = document.getElementById("trackDurationInput");
    if (titleEl) titleEl.value = opt.dataset.title || "";
    if (artistEl) artistEl.value = opt.dataset.artist || "";
    if (durEl && opt.dataset.dur) durEl.value = opt.dataset.dur;
    coverUrl = opt.dataset.art || "";
    coverDataUrl = "";
    searchMenu.hidden = true;
    if (statusEl) statusEl.textContent = "Обложка и данные трека подставлены.";
    refreshCoverImageEl();
    renderPreview();
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".track-search-wrap") && searchMenu) searchMenu.hidden = true;
  });

  // Upload custom cover (resize to <= 520px JPEG for crisp preview & fast Telegram attach)
  document.getElementById("trackCoverFile")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 520;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const cw = Math.round(img.width * scale);
        const ch = Math.round(img.height * scale);
        const c = document.createElement("canvas");
        c.width = cw;
        c.height = ch;
        c.getContext("2d").drawImage(img, 0, 0, cw, ch);
        coverDataUrl = c.toDataURL("image/jpeg", 0.84);
        coverUrl = "";
        if (statusEl) statusEl.textContent = `Загружена своя обложка (${file.name}).`;
        refreshCoverImageEl();
        renderPreview();
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });

  // =========================================================
  // COLOR DROPDOWNS (synced with colors.json)
  // =========================================================
  function closeColorMenus(exceptWrap = null) {
    document.querySelectorAll("[data-track-color-dropdown]").forEach((w) => {
      if (w === exceptWrap) return;
      w.querySelector(".color-select-trigger")?.setAttribute("aria-expanded", "false");
      const m = w.querySelector(".color-select-menu");
      if (m) m.hidden = true;
    });
  }

  async function initColorDropdowns() {
    let colors = Array.isArray(cfg.FILAMENT_COLORS) ? [...cfg.FILAMENT_COLORS] : [];
    try {
      const resp = await fetch(`./colors.json?t=${Date.now()}`, { cache: "no-store" });
      if (resp.ok) {
        const parsed = await resp.json();
        if (Array.isArray(parsed) && parsed.length) colors = parsed;
      }
    } catch (_) {}

    const list = colors.length ? colors : [
      { name: "Чёрный", hex: "#161716" },
      { name: "Белый", hex: "#f4f1ea" },
      { name: "Бордовый", hex: "#9e1f30" },
      { name: "Золотой", hex: "#c9a45c" }
    ];

    function setup(role, defName, defHex) {
      const wrap = document.querySelector(`[data-track-color-dropdown="${role}"]`);
      const trigger = document.getElementById(role === "base" ? "trackBaseColorTrigger" : "trackTextColorTrigger");
      const menu = document.getElementById(role === "base" ? "trackBaseColorMenu" : "trackTextColorMenu");
      const dot = trigger?.querySelector(".color-swatch-dot");
      const label = trigger?.querySelector(".color-select-label");
      if (!wrap || !trigger || !menu || !dot || !label) return;

      const found = list.find((c) => String(c.name || "").toLowerCase().includes(defName.toLowerCase()));
      const start = found ? { name: found.name, hex: found.hex } : { name: defName, hex: defHex };

      const apply = (name, hex) => {
        if (role === "base") baseColor = { name, hex };
        else textColor = { name, hex };
        dot.style.background = hex;
        label.textContent = name;
        renderPreview();
      };
      apply(start.name, start.hex);

      menu.innerHTML = list.map((c) => `
        <button type="button" class="color-select-option ${c.name === start.name ? "active" : ""}" role="option" aria-selected="${c.name === start.name ? "true" : "false"}" data-cname="${escapeHtml(c.name)}" data-chex="${escapeHtml(c.hex)}">
          <span class="color-swatch-dot" style="background:${escapeHtml(c.hex)}" aria-hidden="true"></span>
          <span>${escapeHtml(c.name)}</span>
        </button>
      `).join("");

      trigger.addEventListener("click", (e) => {
        e.stopPropagation();
        const open = trigger.getAttribute("aria-expanded") === "true";
        closeColorMenus(wrap);
        trigger.setAttribute("aria-expanded", open ? "false" : "true");
        menu.hidden = open;
      });
      menu.addEventListener("click", (e) => {
        const opt = e.target.closest(".color-select-option");
        if (!opt) return;
        menu.querySelectorAll(".color-select-option").forEach((o) => {
          const act = o === opt;
          o.classList.toggle("active", act);
          o.setAttribute("aria-selected", act ? "true" : "false");
        });
        apply(opt.dataset.cname || defName, opt.dataset.chex || defHex);
        trigger.setAttribute("aria-expanded", "false");
        menu.hidden = true;
      });
    }

    setup("base", "Чёрный", "#161716");
    setup("text", "Белый", "#f4f1ea");
    document.addEventListener("click", (e) => {
      if (!e.target.closest("[data-track-color-dropdown]")) closeColorMenus();
    });
  }

  // =========================================================
  // RENDER STYLES, SIZES, MOUNTS & SUMMARY
  // =========================================================
  function getTotalPrice() {
    const isCover = activeStyle?.id === "cover";
    const base = isCover
      ? (Number(selectedSize?.price) || 0)
      : (Number(trackCfg.player_base_price) || 1190);
    const styleExtra = Number(activeStyle?.extra) || 0;
    const mountExtra = Number(selectedMount?.extra) || 0;
    const qrAdd = isQrActive() ? (Number(trackCfg.qr_extra) || 0) : 0;
    return Math.max(0, base + styleExtra + mountExtra + qrAdd);
  }

  function renderStyles() {
    const bar = document.getElementById("trackStyleBar");
    if (!bar) return;
    const styles = Array.isArray(trackCfg.styles) && trackCfg.styles.length ? trackCfg.styles : [{ id: "cover", label: "Просто обложка", extra: 0 }];
    const idx = styles.findIndex((s) => s.id === activeStyle?.id);
    activeStyle = styles[idx >= 0 ? idx : 0];
    bar.innerHTML = styles.map((s, i) => {
      const act = s.id === activeStyle.id;
      const ex = Number(s.extra) || 0;
      return `<button type="button" class="filter-pill ${act ? "active" : ""}" role="tab" aria-selected="${act ? "true" : "false"}" data-track-style-idx="${i}">${escapeHtml(s.label)}${ex > 0 ? ` (+${ex} ${escapeHtml(currency)})` : ""}</button>`;
    }).join("");
  }

  function renderSizes() {
    const grid = document.getElementById("trackSizeGrid");
    const sizeField = document.getElementById("trackSizeField");
    const isCover = activeStyle?.id === "cover";
    if (sizeField) sizeField.hidden = !isCover;
    if (!grid) return;
    const sizes = Array.isArray(trackCfg.sizes) && trackCfg.sizes.length ? trackCfg.sizes : [{ label: "12×12 см", cm: 12, price: 990 }];
    const idx = sizes.findIndex((s) => s.label === selectedSize?.label);
    const activeIdx = idx >= 0 ? idx : (sizes.length > 1 ? 1 : 0);
    selectedSize = sizes[activeIdx];
    const extras = Number(selectedMount?.extra) || 0;
    grid.innerHTML = sizes.map((s, i) => {
      const act = i === activeIdx;
      const price = (Number(s.price) || 0) + extras;
      return `
        <button type="button" class="map-size-btn ${act ? "active" : ""}" role="radio" aria-checked="${act ? "true" : "false"}" data-track-size-idx="${i}">
          <strong>${escapeHtml(s.label)}</strong>
          <span>${price.toLocaleString("ru-RU")} ${escapeHtml(currency)}</span>
        </button>
      `;
    }).join("");
  }

  function renderMounts() {
    const grid = document.getElementById("trackMountGrid");
    if (!grid) return;
    const mounts = Array.isArray(trackCfg.mount_options) && trackCfg.mount_options.length ? trackCfg.mount_options : [{ id: "flat", label: "Плоская табличка", extra: 0 }];
    const idx = mounts.findIndex((m) => m.id === selectedMount?.id);
    selectedMount = mounts[idx >= 0 ? idx : 0];
    grid.innerHTML = mounts.map((m, i) => {
      const act = m.id === selectedMount.id;
      const ex = Number(m.extra) || 0;
      return `
        <button type="button" class="map-size-btn ${act ? "active" : ""}" role="radio" aria-checked="${act ? "true" : "false"}" data-track-mount-idx="${i}">
          <strong>${escapeHtml(m.label)}</strong>
          <span>${ex > 0 ? `+${ex.toLocaleString("ru-RU")} ${escapeHtml(currency)}` : "в цене"}</span>
        </button>
      `;
    }).join("");
  }

  function updateSummary() {
    const box = document.getElementById("trackOrderSummary");
    const paramsBox = document.getElementById("trackParamsSummary");
    const qrExtraLabel = document.getElementById("trackQrExtraLabel");
    if (qrExtraLabel) {
      const ex = Number(trackCfg.qr_extra) || 0;
      qrExtraLabel.textContent = ex > 0 ? `+${ex} ${currency} · сканируется прямо с таблички` : "Включено в цену · сканируется прямо с таблички";
    }
    if (!box && !paramsBox) return;
    const total = getTotalPrice();
    const dim = getMeasuredDimensions();
    const html = `
      <div class="order-summary-row"><span>Стиль</span><span>${escapeHtml(activeStyle?.label || "—")}</span></div>
      <div class="order-summary-row"><span>Габариты</span><span>${escapeHtml(dim.label)}</span></div>
      <div class="order-summary-row"><span>Формат</span><span>${escapeHtml(selectedMount?.label || "—")}</span></div>
      ${isQrActive() ? `<div class="order-summary-row"><span>QR-код на трек</span><span>+${(Number(trackCfg.qr_extra) || 0).toLocaleString("ru-RU")} ${escapeHtml(currency)}</span></div>` : ""}
      <div class="order-summary-row order-summary-total"><span>Стоимость</span><span>${total.toLocaleString("ru-RU")} ${escapeHtml(currency)}</span></div>
      <div class="order-summary-note">${escapeHtml(trackCfg.summary_note || "Точную стоимость (с учётом оформления, цвета и доставки) уточним после обработки заявки.")}</div>
    `;
    if (box) box.innerHTML = html;
    if (paramsBox) paramsBox.innerHTML = html;
  }

  async function loadTrackConfig() {
    try {
      const resp = await fetch(`./track-config.json?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) return;
      const data = await resp.json();
      if (!data || typeof data !== "object") return;
      trackCfg = { ...trackCfg, ...data };
      if (data.tool_name) {
        const el = document.getElementById("trackHeroTitle");
        if (el) el.textContent = data.tool_name;
      }
      renderStyles();
      renderMounts();
      renderSizes();
      updateSummary();
      renderPreview();
    } catch (_) {}
  }

  // Events
  document.getElementById("trackStyleBar")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-track-style-idx]");
    if (!btn) return;
    activeStyle = trackCfg.styles[Number(btn.dataset.trackStyleIdx)] || activeStyle;
    renderStyles();
    renderSizes();
    updateSummary();
    renderPreview();
  });

  document.querySelector(".qr-view-switch")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-track-view]");
    if (!btn) return;
    activeView = btn.dataset.trackView || "2d";
    document.querySelectorAll("[data-track-view]").forEach((b) => b.classList.toggle("active", b === btn));
    renderPreview();
  });

  document.getElementById("trackSizeGrid")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-track-size-idx]");
    if (!btn) return;
    selectedSize = trackCfg.sizes[Number(btn.dataset.trackSizeIdx)] || selectedSize;
    renderSizes();
    updateSummary();
    renderPreview();
  });

  document.getElementById("trackMountGrid")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-track-mount-idx]");
    if (!btn) return;
    selectedMount = trackCfg.mount_options[Number(btn.dataset.trackMountIdx)] || selectedMount;
    renderMounts();
    renderSizes();
    updateSummary();
    renderPreview();
  });

  document.getElementById("trackIncludeQr")?.addEventListener("change", (e) => {
    includeQr = Boolean(e.target.checked);
    renderSizes();
    updateSummary();
    renderPreview();
  });

  ["trackTitleInput", "trackArtistInput", "trackProgressRange", "trackDurationInput", "trackLinkInput"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", renderPreview);
  });

  // Checkout modal & Success modal
  const checkoutModal = document.getElementById("trackCheckoutModal");
  function openCheckoutModal() {
    hideAlert(document.getElementById("trackPreAlert"));
    hideAlert(document.getElementById("trackOrderAlert"));
    updateSummary();
    if (!checkoutModal) return;
    checkoutModal.classList.add("open");
    checkoutModal.setAttribute("aria-hidden", "false");
    setTimeout(() => document.getElementById("trackName")?.focus(), 40);
  }
  function closeCheckoutModal() {
    if (!checkoutModal) return;
    checkoutModal.classList.remove("open");
    checkoutModal.setAttribute("aria-hidden", "true");
  }
  document.getElementById("trackOpenCheckoutBtn")?.addEventListener("click", openCheckoutModal);
  document.getElementById("closeTrackCheckoutModal")?.addEventListener("click", closeCheckoutModal);
  checkoutModal?.addEventListener("click", (e) => {
    if (e.target === checkoutModal) closeCheckoutModal();
  });

  function openSuccessModal() {
    const modal = document.getElementById("orderSuccessModal");
    if (!modal) return;
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
    window.K3D_METRIKA?.reachGoal("track_order_submit");
    document.getElementById("orderSuccessOkBtn")?.focus();
  }
  function closeSuccessModal() {
    const modal = document.getElementById("orderSuccessModal");
    if (!modal) return;
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
  }
  document.getElementById("closeOrderSuccessModal")?.addEventListener("click", closeSuccessModal);
  document.getElementById("orderSuccessOkBtn")?.addEventListener("click", closeSuccessModal);
  document.getElementById("orderSuccessModal")?.addEventListener("click", (e) => {
    if (e.target.id === "orderSuccessModal") closeSuccessModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeCheckoutModal();
      closeSuccessModal();
    }
  });

  // Submit order
  document.getElementById("trackOrderForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertEl = document.getElementById("trackOrderAlert");
    const submitBtn = document.getElementById("trackOrderSubmit");
    hideAlert(alertEl);

    if (!isWorkerConfigured) {
      showAlert(alertEl, "error", "TELEGRAM_WORKER_URL не настроен в config.js.");
      return;
    }
    if (Date.now() - lastOrderSentAt < 15000) {
      showAlert(alertEl, "error", "Подождите 15 секунд перед повторной отправкой заявки.");
      return;
    }

    const fd = new FormData(e.target);
    const title = String(document.getElementById("trackTitleInput")?.value || "").trim();
    const artist = String(document.getElementById("trackArtistInput")?.value || "").trim();
    const trackLink = String(document.getElementById("trackLinkInput")?.value || "").trim();
    const durStr = String(document.getElementById("trackDurationInput")?.value || "3:30").trim();
    const totalSec = parseDurationSeconds(durStr);
    const pct = Math.max(0, Math.min(100, Number(document.getElementById("trackProgressRange")?.value) || 37));
    const timeLabel = `${formatTime((totalSec * pct) / 100)} / ${formatTime(totalSec)}`;
    const baseComment = String(fd.get("comment") || "").trim();
    const total = getTotalPrice();

    // Send lightweight SVG (no embedded huge base64 cover inside SVG — cover image sent separately!)
    const svgRaw = buildTrackCardSvg({ omitExternalCover: true });
    const svgToSend = svgRaw.length <= 24000 ? svgRaw : "";

    const dim = getMeasuredDimensions();
    const styleId = activeStyle?.id || "spotify";
    const isCoverOnly = styleId === "cover";
    const isYandex = styleId === "yandex";
    const qrOn = isQrActive();
    const svgW = 360;
    const svgH = isCoverOnly ? 360 : (qrOn ? (isYandex ? 660 : 636) : (isYandex ? 616 : 576));
    const widthMm = Number((dim.wCm * 10).toFixed(2));
    const heightMm = Number((dim.hCm * 10).toFixed(2));
    const mmPerPx = widthMm / svgW;
    const px = (v) => Number((v * mmPerPx).toFixed(2));
    const covX = isCoverOnly ? 24 : (isYandex ? 30 : 24);
    const covY = isCoverOnly ? 24 : (styleId === "classic" ? 42 : 58);
    const covSize = isCoverOnly ? 312 : (isYandex ? 300 : 312);
    const covRx = isCoverOnly ? 14 : (isYandex ? 16 : (styleId === "spotify" ? 10 : 14));
    const titleY = covY + covSize + (isYandex ? 40 : 38);
    const artistY = titleY + 21;
    const barY = artistY + (isYandex ? 28 : 26);
    const barH = styleId === "classic" ? 5 : 3.5;
    const qrY = isYandex ? 580 : 558;
    const qrPayload = qrOn ? (trackLink || `https://music.yandex.ru/search?text=${encodeURIComponent(`${artist} ${title}`.trim())}`) : "";
    let qrMatrixForOrder = null;
    if (qrOn && qrPayload && typeof window.qrcode === "function") {
      try {
        const q = window.qrcode(0, "M");
        q.addData(qrPayload);
        q.make();
        qrMatrixForOrder = q.getModuleCount();
      } catch (_) {}
    }
    const trackOrderJson = {
      schema: "kontur3d.track-order.v1",
      tool: "Trackkontur",
      style_id: styleId,
      style_label: activeStyle?.label || styleId,
      title,
      artist,
      duration: durStr,
      progress_pct: pct,
      svg_viewbox: { w: svgW, h: svgH },
      width_mm: widthMm,
      height_mm: heightMm,
      corner_rx_mm: px(isCoverOnly ? 22 : 28),
      cover_rect_mm: { x: px(covX), y: px(covY), w: px(covSize), h: px(covSize), rx: px(covRx) },
      progress_bar_mm: isCoverOnly ? null : { x: px(24), y: px(barY), w: px(312), h: px(barH), pct },
      qr_enabled: qrOn,
      qr_payload: qrPayload,
      qr_matrix_count: qrMatrixForOrder,
      qr_rect_mm: qrOn ? { x: px(274), y: px(qrY), w: px(62), h: px(62) } : null,
      mount_id: selectedMount?.id || "flat",
      mount_label: selectedMount?.label || "Плоская табличка",
      holes_mm: selectedMount?.id === "holes"
        ? (() => {
            const cr = px(isCoverOnly ? 22 : 28);
            const ox = Number(Math.max(cr + 4.8, px(28)).toFixed(2));
            const oy = Number(Math.max(cr + 4.8, px(24)).toFixed(2));
            return [{ cx: ox, cy: oy, r: 2.1 }, { cx: Number((widthMm - ox).toFixed(2)), cy: oy, r: 2.1 }];
          })()
        : [],
      magnets_mm: selectedMount?.id === "magnet"
        ? (() => {
            const cr = px(isCoverOnly ? 22 : 28);
            const ox = Number(Math.max(cr + 7.2, px(42)).toFixed(2));
            const oy = Number(Math.max(cr + 7.2, px(36)).toFixed(2));
            return [
              { cx: ox, cy: oy, r: 5.15, depth: 2.15 },
              { cx: Number((widthMm - ox).toFixed(2)), cy: oy, r: 5.15, depth: 2.15 },
              { cx: ox, cy: Number((heightMm - oy).toFixed(2)), r: 5.15, depth: 2.15 },
              { cx: Number((widthMm - ox).toFixed(2)), cy: Number((heightMm - oy).toFixed(2)), r: 5.15, depth: 2.15 }
            ];
          })()
        : [],
      base_color: { name: baseColor.name, hex: baseColor.hex },
      text_color: { name: textColor.name, hex: textColor.hex },
      track_url: trackLink,
      cover_url: coverUrl,
      price: total
    };
    const detailsLines = [
      `Трек: ${artist ? `${artist} — ` : ""}${title || "—"}`,
      `Стиль: ${activeStyle?.label || "—"}`,
      `Габариты: ${dim.label}`,
      `Формат: ${selectedMount?.label || "—"}`,
      activeStyle?.id !== "cover" ? `Позиция плеера: ${timeLabel}` : "",
      `QR-код: ${isQrActive() ? "Да" : "Нет"}`,
      `Основа: ${baseColor.name} (${baseColor.hex}) · Текст: ${textColor.name} (${textColor.hex})`,
      trackLink ? `Ссылка: ${trackLink}` : ""
    ].filter(Boolean).join("\n");

    const payload = {
      order_type: trackCfg.tool_name || "Trackkontur",
      product_title: `${trackCfg.tool_name || "Trackkontur"}: ${title || "Обложка"} (${dim.label})`,
      price: total,
      quantity: 1,
      material: "PLA / по согласованию",
      color: `Основа: ${baseColor.name} · Текст: ${textColor.name}`,
      customer_name: String(fd.get("customer_name") || "").trim(),
      customer_contact: String(fd.get("customer_contact") || "").trim(),
      details: detailsLines,
      customer_comment: baseComment,
      comment: [detailsLines, baseComment ? `Комментарий покупателя:\n${baseComment}` : ""].filter(Boolean).join("\n\n"),
      track_url: trackLink,
      cover_url: coverUrl,
      cover_data_url: coverDataUrl && coverDataUrl.length <= 240000 ? coverDataUrl : "",
      track_svg: svgToSend,
      track_order_json: trackOrderJson,
      website: String(fd.get("website") || "").trim(),
      submitted_ms: Date.now() - pageLoadedAt
    };

    submitBtn.disabled = true;
    submitBtn.textContent = "Отправляем макет...";
    try {
      const resp = await fetch(workerUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
      lastOrderSentAt = Date.now();
      e.target.reset();
      updateSummary();
      closeCheckoutModal();
      openSuccessModal();
    } catch (err) {
      console.error(err);
      showAlert(alertEl, "error", "Не удалось отправить заявку. Попробуйте ещё раз чуть позже.");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Подтвердить заказ";
    }
  });

  refreshCoverImageEl();
  renderStyles();
  renderMounts();
  renderSizes();
  updateSummary();
  initColorDropdowns();
  renderPreview();
  loadTrackConfig();
})();
