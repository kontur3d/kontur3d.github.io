/**
 * Конструктор объёмных 3D QR-кодов QRkontur.
 * Генерирует настоящий сканируемый QR-код (vendor/qrcode.min.js),
 * показывает 2D и изометрический 3D предпросмотр, проверяет контраст цветов
 * и отправляет заказ + векторный qr-code.svg в Cloudflare Worker → Telegram.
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

  // Apply branding
  if (cfg.SHOP_NAME) {
    document.querySelectorAll("[data-shop-name]").forEach((el) => {
      el.textContent = cfg.SHOP_NAME;
    });
  }
  if (cfg.SHOP_CITY) {
    document.querySelectorAll("[data-shop-city]").forEach((el) => {
      el.textContent = cfg.SHOP_CITY;
    });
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
  // CONFIG (qr-config.json) & STATE
  // =========================================================
  let qrCfg = {
    tool_name: "QRkontur",
    sizes: [
      { label: "8×8 см", cm: 8, price: 590 },
      { label: "10×10 см", cm: 10, price: 790 },
      { label: "12×12 см", cm: 12, price: 990 },
      { label: "15×15 см", cm: 15, price: 1390 }
    ],
    mount_options: [
      { id: "flat", label: "Плоская табличка", extra: 0 },
      { id: "stand", label: "С подставкой", extra: 250 },
      { id: "holes", label: "С отверстиями", extra: 100 },
      { id: "magnet", "label": "С магнитами", extra: 200 }
    ],
    summary_note: "Точную стоимость (с учётом цвета, крепления и доставки) уточним после обработки заявки."
  };

  let activeType = "url";
  let activeView = "2d";
  let selectedSize = qrCfg.sizes[1] || qrCfg.sizes[0];
  let selectedMount = qrCfg.mount_options[0];
  let baseColor = { name: "Белый", hex: "#f4f1ea" };
  let codeColor = { name: "Чёрный", hex: "#1b1c1a" };
  let currentQrMatrix = null;
  let currentQrPayload = "https://kontur3d.github.io";

  const TYPE_LABELS = {
    url: "Ссылка",
    wifi: "Wi-Fi",
    telegram: "Telegram",
    phone: "Телефон",
    text: "Текст"
  };

  // =========================================================
  // COLOR CONTRAST (WCAG relative luminance)
  // =========================================================
  function hexToRgb(hex) {
    const clean = String(hex || "").replace("#", "").trim();
    if (clean.length === 3) {
      return [
        parseInt(clean[0] + clean[0], 16),
        parseInt(clean[1] + clean[1], 16),
        parseInt(clean[2] + clean[2], 16)
      ];
    }
    if (clean.length !== 6) return [128, 128, 128];
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16)
    ];
  }

  function luminance(hex) {
    const rgb = hexToRgb(hex).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  }

  function contrastRatio(hexA, hexB) {
    const l1 = luminance(hexA);
    const l2 = luminance(hexB);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function shadeHex(hex, factor) {
    const [r, g, b] = hexToRgb(hex);
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
    return `rgb(${clamp(r * factor)}, ${clamp(g * factor)}, ${clamp(b * factor)})`;
  }

  // =========================================================
  // QR PAYLOAD & MATRIX
  // =========================================================
  function escapeWifi(val) {
    return String(val || "").replace(/([\\;,:"])/g, "\\$1");
  }

  function buildQrPayload() {
    switch (activeType) {
      case "wifi": {
        const ssid = String(document.getElementById("qrWifiSsid")?.value || "").trim();
        const pass = String(document.getElementById("qrWifiPass")?.value || "");
        const enc = String(document.getElementById("qrWifiEnc")?.value || "WPA");
        if (!ssid) return "";
        const passPart = enc === "nopass" ? "" : `P:${escapeWifi(pass)};`;
        return `WIFI:T:${enc};S:${escapeWifi(ssid)};${passPart};`;
      }
      case "telegram": {
        const raw = String(document.getElementById("qrTgInput")?.value || "").trim();
        if (!raw) return "";
        if (/^https?:\/\//i.test(raw)) return raw;
        return `https://t.me/${raw.replace(/^@/, "")}`;
      }
      case "phone": {
        const raw = String(document.getElementById("qrPhoneInput")?.value || "").trim();
        if (!raw) return "";
        return `tel:${raw.replace(/[^\d+]/g, "")}`;
      }
      case "text": {
        return String(document.getElementById("qrTextInput")?.value || "").trim();
      }
      default: {
        return String(document.getElementById("qrUrlInput")?.value || "").trim();
      }
    }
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
        for (let c = 0; c < count; c++) {
          row.push(qr.isDark(r, c));
        }
        cells.push(row);
      }
      return { count, cells };
    } catch (_) {
      return null;
    }
  }

  function buildQrSvg(matrix, fgHex, bgHex, caption, opts = {}) {
    const compact = Boolean(opts.compact);
    if (!matrix) return "";
    const quiet = 3;
    const n = matrix.count;
    const cell = compact ? 1 : 10;
    const gridPx = (n + quiet * 2) * cell;
    const hasCaption = Boolean(caption && String(caption).trim());
    const capPad = hasCaption ? (compact ? 4 : 42) : 0;
    const w = gridPx;
    const h = gridPx + capPad;
    const rad = compact ? 0 : 18;

    let pathD = "";
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!matrix.cells[r][c]) continue;
        const x = (c + quiet) * cell;
        const y = (r + quiet) * cell;
        pathD += `M${x},${y}h${cell}v${cell}h-${cell}z`;
      }
    }

    const capEl = hasCaption
      ? `<text x="${w / 2}" y="${gridPx + (compact ? 2.6 : 16)}" text-anchor="middle" fill="${escapeHtml(fgHex)}" font-family="Inter, Arial, sans-serif" font-weight="600" font-size="${compact ? 2.4 : 24}">${escapeHtml(String(caption).trim())}</text>`
      : "";

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" shape-rendering="crispEdges"><rect x="0" y="0" width="${w}" height="${h}" rx="${rad}" ry="${rad}" fill="${escapeHtml(bgHex)}"/><path d="${pathD}" fill="${escapeHtml(fgHex)}"/>${capEl}</svg>`;
  }

  // Isometric 3D extruded plate preview on <canvas>
  function renderQr3D(matrix, fgHex, bgHex, caption) {
    const canvas = document.getElementById("qrPreview3d");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle studio backdrop
    const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.45, 40, w * 0.5, h * 0.5, w * 0.65);
    bgGrad.addColorStop(0, "#1c3128");
    bgGrad.addColorStop(1, "#0d1a14");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    if (!matrix) {
      ctx.fillStyle = "rgba(239, 234, 224, 0.7)";
      ctx.font = "500 18px Inter, Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Введите данные для генерации QR-кода", w / 2, h / 2);
      return;
    }

    const n = matrix.count;
    const quiet = 3;
    const hasCaption = Boolean(caption && String(caption).trim());
    const gridUnits = n + quiet * 2;
    const totalYUnits = gridUnits + (hasCaption ? 4.2 : 0);

    // Isometric projection (30° tilt-like balanced studio angle)
    const scale = Math.min(w * 0.68, h * 0.72) / (gridUnits * 1.15);
    const cosA = 0.88;
    const sinA = 0.46;
    const cx = w / 2;
    const cy = h * 0.52;
    const baseThick = 18;
    const modH = Math.max(3, Math.min(6, scale * 0.55));

    function iso(x, y, z) {
      const dx = x - gridUnits / 2;
      const dy = y - totalYUnits / 2;
      return {
        x: cx + (dx - dy) * cosA * scale,
        y: cy + (dx + dy) * sinA * scale - z
      };
    }

    function poly(pts, fill, stroke) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
    }

    // Drop shadow under plate
    const sh = 14;
    poly(
      [
        iso(0, 0, -baseThick - sh),
        iso(gridUnits, 0, -baseThick - sh),
        iso(gridUnits, totalYUnits, -baseThick - sh),
        iso(0, totalYUnits, -baseThick - sh)
      ],
      "rgba(0, 0, 0, 0.36)"
    );

    // Plate sides (left/bottom-left & right/bottom-right)
    poly(
      [
        iso(0, totalYUnits, 0),
        iso(gridUnits, totalYUnits, 0),
        iso(gridUnits, totalYUnits, -baseThick),
        iso(0, totalYUnits, -baseThick)
      ],
      shadeHex(bgHex, 0.72)
    );
    poly(
      [
        iso(gridUnits, 0, 0),
        iso(gridUnits, totalYUnits, 0),
        iso(gridUnits, totalYUnits, -baseThick),
        iso(gridUnits, 0, -baseThick)
      ],
      shadeHex(bgHex, 0.56)
    );

    // Plate top surface
    poly(
      [
        iso(0, 0, 0),
        iso(gridUnits, 0, 0),
        iso(gridUnits, totalYUnits, 0),
        iso(0, totalYUnits, 0)
      ],
      bgHex,
      shadeHex(bgHex, 0.88)
    );

    // Raised QR modules (drawn back-to-front by r+c)
    const sideLeft = shadeHex(fgHex, 0.78);
    const sideRight = shadeHex(fgHex, 0.58);
    const topFace = fgHex;
    const sumMax = (n - 1) * 2;
    for (let s = 0; s <= sumMax; s++) {
      for (let r = 0; r < n; r++) {
        const c = s - r;
        if (c < 0 || c >= n || !matrix.cells[r][c]) continue;
        const x0 = quiet + c;
        const y0 = quiet + r;
        const x1 = x0 + 1.02;
        const y1 = y0 + 1.02;

        // Bottom-left side
        poly([iso(x0, y1, modH), iso(x1, y1, modH), iso(x1, y1, 0), iso(x0, y1, 0)], sideLeft);
        // Bottom-right side
        poly([iso(x1, y0, modH), iso(x1, y1, modH), iso(x1, y1, 0), iso(x1, y0, 0)], sideRight);
        // Top
        poly([iso(x0, y0, modH), iso(x1, y0, modH), iso(x1, y1, modH), iso(x0, y1, modH)], topFace);
      }
    }

    // Optional caption along front edge
    if (hasCaption) {
      const capPt = iso(gridUnits / 2, gridUnits + 2.0, 1);
      ctx.save();
      ctx.translate(capPt.x, capPt.y);
      ctx.transform(cosA, sinA, -cosA, sinA, 0, 0);
      ctx.fillStyle = fgHex;
      ctx.font = `600 ${Math.max(12, Math.round(scale * 2.1))}px Inter, Arial, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(caption).trim(), 0, 0);
      ctx.restore();
    }
  }

  function renderPreviewAndMeta() {
    const preview2d = document.getElementById("qrPreview2d");
    const preview3d = document.getElementById("qrPreview3d");
    const metaText = document.getElementById("qrMetaText");
    const contrastWarn = document.getElementById("qrContrastWarn");
    const caption = String(document.getElementById("qrCaption")?.value || "").trim();

    currentQrPayload = buildQrPayload();
    currentQrMatrix = computeQrMatrix(currentQrPayload);

    if (preview2d) {
      if (currentQrMatrix) {
        preview2d.innerHTML = buildQrSvg(currentQrMatrix, codeColor.hex, baseColor.hex, caption);
      } else {
        preview2d.innerHTML = `<div class="qr-empty-hint">Заполните поле выше, чтобы увидеть готовый QR-код</div>`;
      }
      preview2d.hidden = activeView !== "2d";
    }

    if (preview3d) {
      preview3d.hidden = activeView !== "3d";
      if (activeView === "3d") {
        renderQr3D(currentQrMatrix, codeColor.hex, baseColor.hex, caption);
      }
    }

    if (metaText) {
      if (currentQrMatrix) {
        const short = currentQrPayload.length > 48
          ? currentQrPayload.slice(0, 48) + "…"
          : currentQrPayload;
        metaText.textContent = `${short} · ${currentQrMatrix.count}×${currentQrMatrix.count} модулей`;
      } else {
        metaText.textContent = "Введите ссылку, Wi-Fi или текст";
      }
    }

    if (contrastWarn) {
      const ratio = contrastRatio(baseColor.hex, codeColor.hex);
      contrastWarn.hidden = ratio >= 3.0;
    }

    renderSizes();
    updateSummary();
  }

  // =========================================================
  // COLOR DROPDOWNS (synced with colors.json)
  // =========================================================
  function closeColorMenus(exceptWrap = null) {
    document.querySelectorAll("[data-qr-color-dropdown]").forEach((w) => {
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

    const fallbackList = colors.length ? colors : [
      { name: "Белый", hex: "#f4f1ea" },
      { name: "Чёрный", hex: "#1b1c1a" },
      { name: "Красный", hex: "#9e1f30" },
      { name: "Золотой", hex: "#c9a45c" }
    ];

    function setup(role, defaultName, defaultHex) {
      const wrap = document.querySelector(`[data-qr-color-dropdown="${role}"]`);
      const trigger = document.getElementById(role === "base" ? "qrBaseColorTrigger" : "qrCodeColorTrigger");
      const menu = document.getElementById(role === "base" ? "qrBaseColorMenu" : "qrCodeColorMenu");
      const nameInput = document.getElementById(role === "base" ? "qrBaseColorName" : "qrCodeColorName");
      const hexInput = document.getElementById(role === "base" ? "qrBaseColorHex" : "qrCodeColorHex");
      const dotEl = trigger?.querySelector(".color-swatch-dot");
      const labelEl = trigger?.querySelector(".color-select-label");
      if (!wrap || !trigger || !menu || !dotEl || !labelEl) return;

      const match = fallbackList.find((c) => String(c.name || "").toLowerCase().includes(defaultName.toLowerCase()));
      const startColor = match ? { name: match.name, hex: match.hex } : { name: defaultName, hex: defaultHex };

      const applyColor = (name, hex) => {
        if (role === "base") baseColor = { name, hex };
        else codeColor = { name, hex };
        if (nameInput) nameInput.value = name;
        if (hexInput) hexInput.value = hex;
        dotEl.style.background = hex;
        labelEl.textContent = name;
        renderPreviewAndMeta();
      };

      applyColor(startColor.name, startColor.hex);

      menu.innerHTML = fallbackList.map((c) => `
        <button type="button" class="color-select-option ${c.name === startColor.name ? "active" : ""}" role="option" aria-selected="${c.name === startColor.name ? "true" : "false"}" data-cname="${escapeHtml(c.name)}" data-chex="${escapeHtml(c.hex)}">
          <span class="color-swatch-dot" style="background:${escapeHtml(c.hex)}" aria-hidden="true"></span>
          <span>${escapeHtml(c.name)}</span>
        </button>
      `).join("");

      trigger.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = trigger.getAttribute("aria-expanded") === "true";
        closeColorMenus(wrap);
        trigger.setAttribute("aria-expanded", isOpen ? "false" : "true");
        menu.hidden = isOpen;
      });

      menu.addEventListener("click", (e) => {
        const opt = e.target.closest(".color-select-option");
        if (!opt) return;
        menu.querySelectorAll(".color-select-option").forEach((o) => {
          const active = o === opt;
          o.classList.toggle("active", active);
          o.setAttribute("aria-selected", active ? "true" : "false");
        });
        applyColor(opt.dataset.cname || defaultName, opt.dataset.chex || defaultHex);
        trigger.setAttribute("aria-expanded", "false");
        menu.hidden = true;
      });
    }

    setup("base", "Белый", "#f4f1ea");
    setup("code", "Чёрный", "#1b1c1a");

    document.addEventListener("click", (e) => {
      if (!e.target.closest("[data-qr-color-dropdown]")) {
        closeColorMenus();
      }
    });
  }

  // =========================================================
  // SIZE / MOUNT SELECTION & SUMMARY
  // =========================================================
  function getTotalPrice() {
    return Math.max(0, (Number(selectedSize?.price) || 0) + (Number(selectedMount?.extra) || 0));
  }

  function getQrMeasuredLabel(sizeObj) {
    const baseCm = Math.max(1, Number(sizeObj?.cm) || 10);
    const caption = String(document.getElementById("qrCaption")?.value || "").trim();
    if (!caption) return `${baseCm}×${baseCm} см`;
    // Exact ratio from buildQrSvg(): quiet=3 => gridPx = (n + 6) * 10, capPad = 42
    const n = currentQrMatrix ? currentQrMatrix.count : 25;
    const gridPx = (n + 6) * 10;
    const hCm = Number((baseCm * ((gridPx + 42) / gridPx)).toFixed(1));
    const fmt = (v) => v.toLocaleString("ru-RU", { maximumFractionDigits: 1 });
    return `${fmt(baseCm)}×${fmt(hCm)} см`;
  }

  function renderSizes() {
    const grid = document.getElementById("qrSizeGrid");
    if (!grid) return;
    const sizes = Array.isArray(qrCfg.sizes) && qrCfg.sizes.length ? qrCfg.sizes : [{ label: "10×10 см", cm: 10, price: 790 }];
    const idx = sizes.findIndex((s) => s.label === selectedSize?.label);
    const activeIdx = idx >= 0 ? idx : (sizes.length > 1 ? 1 : 0);
    selectedSize = sizes[activeIdx];
    const mountExtra = Number(selectedMount?.extra) || 0;

    grid.innerHTML = sizes.map((s, i) => {
      const active = i === activeIdx;
      const shownPrice = (Number(s.price) || 0) + mountExtra;
      const shownLabel = getQrMeasuredLabel(s);
      return `
        <button type="button" class="map-size-btn ${active ? "active" : ""}" role="radio" aria-checked="${active ? "true" : "false"}" data-qr-size-idx="${i}">
          <strong>${escapeHtml(shownLabel)}</strong>
          <span>${shownPrice.toLocaleString("ru-RU")} ${escapeHtml(currency)}</span>
        </button>
      `;
    }).join("");
  }

  function renderMounts() {
    const grid = document.getElementById("qrMountGrid");
    if (!grid) return;
    const mounts = Array.isArray(qrCfg.mount_options) && qrCfg.mount_options.length
      ? qrCfg.mount_options
      : [{ id: "flat", label: "Плоская табличка", extra: 0 }];
    const idx = mounts.findIndex((m) => m.id === selectedMount?.id);
    const activeIdx = idx >= 0 ? idx : 0;
    selectedMount = mounts[activeIdx];

    grid.innerHTML = mounts.map((m, i) => {
      const active = i === activeIdx;
      const extra = Number(m.extra) || 0;
      return `
        <button type="button" class="map-size-btn ${active ? "active" : ""}" role="radio" aria-checked="${active ? "true" : "false"}" data-qr-mount-idx="${i}">
          <strong>${escapeHtml(m.label)}</strong>
          <span>${extra > 0 ? `+${extra.toLocaleString("ru-RU")} ${escapeHtml(currency)}` : "в цене"}</span>
        </button>
      `;
    }).join("");
  }

  function updateSummary() {
    const box = document.getElementById("qrOrderSummary");
    const paramsBox = document.getElementById("qrParamsSummary");
    if (!box && !paramsBox) return;
    const total = getTotalPrice();
    const measuredLabel = getQrMeasuredLabel(selectedSize);
    const hasCaption = Boolean(String(document.getElementById("qrCaption")?.value || "").trim());
    const html = `
      <div class="order-summary-row">
        <span>Тип кода</span>
        <span>${escapeHtml(TYPE_LABELS[activeType] || activeType)}</span>
      </div>
      <div class="order-summary-row">
        <span>Размер</span>
        <span>${escapeHtml(measuredLabel)}${hasCaption ? " (с подписью)" : ""}</span>
      </div>
      <div class="order-summary-row">
        <span>Формат</span>
        <span>${escapeHtml(selectedMount?.label || "—")}</span>
      </div>
      <div class="order-summary-row order-summary-total">
        <span>Стоимость</span>
        <span>${total.toLocaleString("ru-RU")} ${escapeHtml(currency)}</span>
      </div>
      <div class="order-summary-note">
        ${escapeHtml(qrCfg.summary_note || "Точную стоимость (с учётом цвета, крепления и доставки) уточним после обработки заявки.")}
      </div>
    `;
    if (box) box.innerHTML = html;
    if (paramsBox) paramsBox.innerHTML = html;
  }

  async function loadQrConfig() {
    try {
      const resp = await fetch(`./qr-config.json?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) return;
      const data = await resp.json();
      if (!data || typeof data !== "object") return;
      qrCfg = { ...qrCfg, ...data };
      if (data.tool_name) {
        const titleEl = document.getElementById("qrHeroTitle");
        if (titleEl) titleEl.textContent = data.tool_name;
      }
      renderMounts();
      renderSizes();
      updateSummary();
    } catch (_) {}
  }

  // Events: QR type tabs
  document.querySelector(".qr-type-bar")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-qr-type]");
    if (!btn) return;
    activeType = btn.dataset.qrType || "url";
    document.querySelectorAll("[data-qr-type]").forEach((b) => {
      const active = b === btn;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll("[data-qr-panel]").forEach((p) => {
      p.hidden = p.dataset.qrPanel !== activeType;
    });
    renderPreviewAndMeta();
    updateSummary();
  });

  // Events: 2D / 3D preview switch
  document.querySelector(".qr-view-switch")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-qr-view]");
    if (!btn) return;
    activeView = btn.dataset.qrView || "2d";
    document.querySelectorAll("[data-qr-view]").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    renderPreviewAndMeta();
  });

  // Live preview updates on any data/caption input
  ["qrUrlInput", "qrWifiSsid", "qrWifiPass", "qrWifiEnc", "qrTgInput", "qrPhoneInput", "qrTextInput", "qrCaption"].forEach((id) => {
    const el = document.getElementById(id);
    el?.addEventListener("input", renderPreviewAndMeta);
    el?.addEventListener("change", renderPreviewAndMeta);
  });

  document.getElementById("qrSizeGrid")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-qr-size-idx]");
    if (!btn) return;
    const idx = Number(btn.dataset.qrSizeIdx);
    if (!qrCfg.sizes[idx]) return;
    selectedSize = qrCfg.sizes[idx];
    renderSizes();
    updateSummary();
  });

  document.getElementById("qrMountGrid")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-qr-mount-idx]");
    if (!btn) return;
    const idx = Number(btn.dataset.qrMountIdx);
    if (!qrCfg.mount_options[idx]) return;
    selectedMount = qrCfg.mount_options[idx];
    renderMounts();
    renderSizes();
    updateSummary();
  });

  // Checkout modal & Success modal
  const checkoutModal = document.getElementById("qrCheckoutModal");
  function openCheckoutModal() {
    const preAlert = document.getElementById("qrPreAlert");
    hideAlert(preAlert);
    if (!currentQrMatrix || !currentQrPayload) {
      showAlert(preAlert, "error", "Введите данные для QR-кода (ссылку, имя Wi-Fi, Telegram, телефон или текст).");
      return;
    }
    hideAlert(document.getElementById("qrOrderAlert"));
    updateSummary();
    if (!checkoutModal) return;
    checkoutModal.classList.add("open");
    checkoutModal.setAttribute("aria-hidden", "false");
    setTimeout(() => document.getElementById("qrName")?.focus(), 40);
  }
  function closeCheckoutModal() {
    if (!checkoutModal) return;
    checkoutModal.classList.remove("open");
    checkoutModal.setAttribute("aria-hidden", "true");
  }
  document.getElementById("qrOpenCheckoutBtn")?.addEventListener("click", openCheckoutModal);
  document.getElementById("closeQrCheckoutModal")?.addEventListener("click", closeCheckoutModal);
  checkoutModal?.addEventListener("click", (e) => {
    if (e.target === checkoutModal) closeCheckoutModal();
  });

  function openSuccessModal() {
    const modal = document.getElementById("orderSuccessModal");
    if (!modal) return;
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
    window.K3D_METRIKA?.reachGoal("qr_order_submit");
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
  const orderForm = document.getElementById("qrOrderForm");
  orderForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertEl = document.getElementById("qrOrderAlert");
    const submitBtn = document.getElementById("qrOrderSubmit");
    hideAlert(alertEl);

    if (!currentQrMatrix || !currentQrPayload) {
      showAlert(alertEl, "error", "Введите данные для QR-кода (ссылку, имя Wi-Fi, Telegram, телефон или текст).");
      return;
    }
    if (!isWorkerConfigured) {
      showAlert(alertEl, "error", "TELEGRAM_WORKER_URL не настроен в config.js.");
      return;
    }
    if (Date.now() - lastOrderSentAt < 15000) {
      showAlert(alertEl, "error", "Подождите 15 секунд перед повторной отправкой заявки.");
      return;
    }

    const fd = new FormData(orderForm);
    const caption = String(document.getElementById("qrCaption")?.value || "").trim();
    const baseComment = String(fd.get("comment") || "").trim();
    const total = getTotalPrice();
    const svgCompact = buildQrSvg(currentQrMatrix, codeColor.hex, baseColor.hex, caption, { compact: true });
    const svgToSend = svgCompact.length <= 16000 ? svgCompact : "";

    const measuredLabel = getQrMeasuredLabel(selectedSize);
    const widthCm = Math.max(5, Number(selectedSize?.cm) || 10);
    const widthMm = Number((widthCm * 10).toFixed(1));
    const quiet = 3;
    const gridPx = (currentQrMatrix.count + quiet * 2) * 10;
    const capPad = caption ? 42 : 0;
    const heightMm = Number((widthMm * ((gridPx + capPad) / gridPx)).toFixed(1));
    const qrOrderJson = {
      schema: "kontur3d.qr-order.v1",
      tool: "QRkontur",
      type: activeType,
      payload: currentQrPayload,
      caption,
      width_cm: widthCm,
      width_mm: widthMm,
      height_mm: heightMm,
      mount_id: selectedMount.id,
      mount_label: selectedMount.label,
      base_color: { name: baseColor.name, hex: baseColor.hex },
      qr_color: { name: codeColor.name, hex: codeColor.hex },
      matrix_count: currentQrMatrix.count,
      price: total
    };
    const detailsLines = [
      `Тип QR: ${TYPE_LABELS[activeType] || activeType}`,
      `Содержимое: ${currentQrPayload}`,
      `Размер: ${measuredLabel}${caption ? " (увеличен под подпись)" : ""}`,
      `Формат: ${selectedMount.label}${selectedMount.extra > 0 ? ` (+${selectedMount.extra} ${currency})` : ""}`,
      `Цвет основы: ${baseColor.name} (${baseColor.hex})`,
      `Цвет QR-кода: ${codeColor.name} (${codeColor.hex})`,
      caption ? `Подпись: ${caption}` : "",
      `Матрица: ${currentQrMatrix.count}×${currentQrMatrix.count} модулей`
    ].filter(Boolean).join("\n");

    const payload = {
      order_type: qrCfg.tool_name || "QRkontur",
      product_title: `${qrCfg.tool_name || "QRkontur"}: ${TYPE_LABELS[activeType] || activeType} (${measuredLabel})`,
      price: total,
      quantity: 1,
      material: "PLA / по согласованию",
      color: `Основа: ${baseColor.name} · QR: ${codeColor.name}`,
      customer_name: String(fd.get("customer_name") || "").trim(),
      customer_contact: String(fd.get("customer_contact") || "").trim(),
      details: detailsLines,
      customer_comment: baseComment,
      comment: [detailsLines, baseComment ? `Комментарий покупателя:\n${baseComment}` : ""].filter(Boolean).join("\n\n"),
      qr_type: activeType,
      qr_data: currentQrPayload,
      qr_svg: svgToSend,
      qr_order_json: qrOrderJson,
      website: String(fd.get("website") || "").trim(),
      submitted_ms: Date.now() - pageLoadedAt
    };

    submitBtn.disabled = true;
    submitBtn.textContent = "Отправляем и готовим qr-code.svg...";
    try {
      const resp = await fetch(workerUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
      lastOrderSentAt = Date.now();
      orderForm.reset();
      renderPreviewAndMeta();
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

  renderMounts();
  renderSizes();
  updateSummary();
  initColorDropdowns();
  renderPreviewAndMeta();
  loadQrConfig();
})();
