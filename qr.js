/**
 * Конструктор объёмных 3D QR-кодов и NFC-табличек QRkontur.
 * Генерирует сканируемый QR-код (vendor/qrcode.min.js), проверяет контраст и инверсию цветов,
 * поддерживает комбинирование креплений («Фулл комплект») и встроенный NFC-чип (NTAG215).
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
      { id: "magnet", label: "С магнитами", extra: 200 }
    ],
    full_kit_extra: 450,
    nfc_extra: 200,
    summary_note: "Точную стоимость (с учётом цвета, крепления и доставки) уточним после обработки заявки."
  };

  let activeType = "url";
  let selectedSize = qrCfg.sizes[1] || qrCfg.sizes[0];
  let selectedMounts = new Set(); // empty = flat; can combine stand, holes, magnet
  let nfcEnabled = false;
  let nfcOnly = false;
  let baseColor = { name: "Белый", hex: "#f4f1ea" };
  let codeColor = { name: "Чёрный", hex: "#1b1c1a" };
  let currentQrMatrix = null;
  let currentQrPayload = "https://kontur3d.github.io";
  let applyColorRole = { base: () => {}, code: () => {} };

  const TYPE_LABELS = {
    url: "Ссылка",
    wifi: "Wi-Fi",
    telegram: "Telegram",
    phone: "Телефон",
    text: "Текст"
  };

  // =========================================================
  // COLOR CONTRAST & SCANNABILITY (WCAG luminance + inversion check)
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

  function buildNfcOnlySvg(fgHex, bgHex, caption, hasHoles) {
    const w = 320;
    const h = caption ? 358 : 320;
    const holesEl = hasHoles
      ? `<circle cx="24" cy="24" r="7" fill="#ede7db" stroke="${escapeHtml(fgHex)}" stroke-opacity="0.25" stroke-width="1.5"/>
         <circle cx="${w - 24}" cy="24" r="7" fill="#ede7db" stroke="${escapeHtml(fgHex)}" stroke-opacity="0.25" stroke-width="1.5"/>`
      : "";
    const capEl = caption
      ? `<text x="${w / 2}" y="318" text-anchor="middle" fill="${escapeHtml(fgHex)}" font-family="Inter, Arial, sans-serif" font-weight="600" font-size="22">${escapeHtml(caption)}</text>`
      : "";
    const cy = caption ? 148 : 160;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
      <rect x="0" y="0" width="${w}" height="${h}" rx="20" ry="20" fill="${escapeHtml(bgHex)}"/>
      ${holesEl}
      <g transform="translate(${w / 2}, ${cy})" fill="none" stroke="${escapeHtml(fgHex)}" stroke-linecap="round">
        <circle cx="0" cy="0" r="68" stroke-width="2.5" stroke-opacity="0.25"/>
        <circle cx="-18" cy="0" r="7" fill="${escapeHtml(fgHex)}" stroke="none"/>
        <path d="M -2 -18 A 24 24 0 0 1 -2 18" stroke-width="5"/>
        <path d="M 12 -32 A 42 42 0 0 1 12 32" stroke-width="5"/>
        <path d="M 26 -46 A 60 60 0 0 1 26 46" stroke-width="5"/>
      </g>
      <text x="${w / 2}" y="${cy + 94}" text-anchor="middle" fill="${escapeHtml(fgHex)}" fill-opacity="0.72" font-family="JetBrains Mono, monospace" font-weight="500" font-size="13" letter-spacing="2">TAP · NFC</text>
      ${capEl}
    </svg>`;
  }

  function buildQrSvg(matrix, fgHex, bgHex, caption, opts = {}) {
    const compact = Boolean(opts.compact);
    const previewMode = Boolean(opts.preview);
    if (!matrix) return "";
    const quiet = 3;
    const n = matrix.count;
    const cell = compact ? 1 : 10;
    const gridPx = (n + quiet * 2) * cell;
    const cleanCaption = caption ? String(caption).trim() : "";
    const hasCaption = Boolean(cleanCaption);
    const showNfcFooter = previewMode && nfcEnabled && !hasCaption;
    const capPad = (hasCaption || showNfcFooter) ? (compact ? 4 : 42) : 0;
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

    const holesEl = (previewMode && selectedMounts.has("holes"))
      ? `<circle cx="${quiet * cell * 0.55}" cy="${quiet * cell * 0.55}" r="${cell * 0.72}" fill="#e5dfd3" stroke="${escapeHtml(fgHex)}" stroke-opacity="0.3" stroke-width="1.2"/>
         <circle cx="${w - quiet * cell * 0.55}" cy="${quiet * cell * 0.55}" r="${cell * 0.72}" fill="#e5dfd3" stroke="${escapeHtml(fgHex)}" stroke-opacity="0.3" stroke-width="1.2"/>`
      : "";

    const footerLabel = hasCaption
      ? (previewMode && nfcEnabled ? `${cleanCaption} · NFC` : cleanCaption)
      : (showNfcFooter ? "QR + NFC" : "");

    const capEl = footerLabel
      ? `<text x="${w / 2}" y="${gridPx + (compact ? 2.6 : 16)}" text-anchor="middle" fill="${escapeHtml(fgHex)}" font-family="Inter, Arial, sans-serif" font-weight="600" font-size="${compact ? 2.4 : 22}">${escapeHtml(footerLabel)}</text>`
      : "";

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" shape-rendering="crispEdges"><rect x="0" y="0" width="${w}" height="${h}" rx="${rad}" ry="${rad}" fill="${escapeHtml(bgHex)}"/>${holesEl}<path d="${pathD}" fill="${escapeHtml(fgHex)}"/>${capEl}</svg>`;
  }

  function renderPreviewAndMeta() {
    const preview2d = document.getElementById("qrPreview2d");
    const metaText = document.getElementById("qrMetaText");
    const statusBadge = document.getElementById("qrContrastStatus");
    const warnBox = document.getElementById("qrContrastWarnBox");
    const warnText = document.getElementById("qrContrastWarnText");
    const caption = String(document.getElementById("qrCaption")?.value || "").trim();

    currentQrPayload = buildQrPayload();
    currentQrMatrix = computeQrMatrix(currentQrPayload);

    if (preview2d) {
      if (nfcEnabled && nfcOnly) {
        preview2d.innerHTML = buildNfcOnlySvg(codeColor.hex, baseColor.hex, caption, selectedMounts.has("holes"));
      } else if (currentQrMatrix) {
        preview2d.innerHTML = buildQrSvg(currentQrMatrix, codeColor.hex, baseColor.hex, caption, { preview: true });
      } else {
        preview2d.innerHTML = `<div class="qr-empty-hint">Заполните поле выше, чтобы увидеть готовый макет</div>`;
      }
      preview2d.classList.toggle("has-stand", selectedMounts.has("stand"));
    }

    if (metaText) {
      if (currentQrPayload) {
        const short = currentQrPayload.length > 42
          ? currentQrPayload.slice(0, 42) + "…"
          : currentQrPayload;
        if (nfcEnabled && nfcOnly) {
          metaText.textContent = `${short} · NFC NTAG215`;
        } else if (currentQrMatrix) {
          metaText.textContent = `${short} · ${currentQrMatrix.count}×${currentQrMatrix.count}${nfcEnabled ? " + NFC" : ""}`;
        }
      } else {
        metaText.textContent = "Введите ссылку, Wi-Fi или текст";
      }
    }

    // Readability & inversion check for 3D-printed QR codes
    const ratio = contrastRatio(baseColor.hex, codeColor.hex);
    const ratioStr = ratio.toFixed(1);
    const isInverted = luminance(baseColor.hex) < luminance(codeColor.hex);

    if (nfcEnabled && nfcOnly) {
      if (statusBadge) {
        statusBadge.className = "qr-contrast-badge is-ok";
        statusBadge.textContent = "NFC работает в любом цвете";
      }
      if (warnBox) warnBox.hidden = true;
    } else if (ratio < 4.5) {
      if (statusBadge) {
        statusBadge.className = "qr-contrast-badge is-err";
        statusBadge.textContent = `Контраст ${ratioStr}:1 · слабо`;
      }
      if (warnBox && warnText) {
        warnText.textContent = "Низкий контраст цветов — на 3D-рельефе камера может не считать QR-код. Выберите более контрастную пару (идеально: светлая основа + тёмный код).";
        warnBox.hidden = false;
      }
    } else if (isInverted) {
      if (statusBadge) {
        statusBadge.className = "qr-contrast-badge is-warn";
        statusBadge.textContent = `Инверсия · ${ratioStr}:1`;
      }
      if (warnBox && warnText) {
        warnText.textContent = "Инвертированный QR (тёмный фон + светлый код): часть камер хуже сканирует такие таблички, особенно при боковом свете. Надёжнее светлая основа + тёмный код.";
        warnBox.hidden = false;
      }
    } else {
      if (statusBadge) {
        statusBadge.className = "qr-contrast-badge is-ok";
        statusBadge.textContent = `Читается отлично · ${ratioStr}:1`;
      }
      if (warnBox) warnBox.hidden = true;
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

      const applyColor = (name, hex, silent = false) => {
        if (role === "base") baseColor = { name, hex };
        else codeColor = { name, hex };
        if (nameInput) nameInput.value = name;
        if (hexInput) hexInput.value = hex;
        dotEl.style.background = hex;
        labelEl.textContent = name;
        menu.querySelectorAll(".color-select-option").forEach((o) => {
          const active = o.dataset.cname === name;
          o.classList.toggle("active", active);
          o.setAttribute("aria-selected", active ? "true" : "false");
        });
        if (!silent) renderPreviewAndMeta();
      };
      applyColorRole[role] = applyColor;

      menu.innerHTML = fallbackList.map((c) => `
        <button type="button" class="color-select-option ${c.name === startColor.name ? "active" : ""}" role="option" aria-selected="${c.name === startColor.name ? "true" : "false"}" data-cname="${escapeHtml(c.name)}" data-chex="${escapeHtml(c.hex)}">
          <span class="color-swatch-dot" style="background:${escapeHtml(c.hex)}" aria-hidden="true"></span>
          <span>${escapeHtml(c.name)}</span>
        </button>
      `).join("");

      applyColor(startColor.name, startColor.hex, true);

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
        applyColor(opt.dataset.cname || defaultName, opt.dataset.chex || defaultHex);
        trigger.setAttribute("aria-expanded", "false");
        menu.hidden = true;
      });
    }

    setup("base", "Белый", "#f4f1ea");
    setup("code", "Чёрный", "#1b1c1a");
    renderPreviewAndMeta();

    document.addEventListener("click", (e) => {
      if (!e.target.closest("[data-qr-color-dropdown]")) {
        closeColorMenus();
      }
    });
  }

  document.getElementById("qrSwapColorsBtn")?.addEventListener("click", () => {
    const prevBase = { ...baseColor };
    const prevCode = { ...codeColor };
    applyColorRole.base(prevCode.name, prevCode.hex, true);
    applyColorRole.code(prevBase.name, prevBase.hex, false);
  });

  // =========================================================
  // SIZE / MULTI-MOUNT / FULL KIT / NFC & SUMMARY
  // =========================================================
  function getAddonOptions() {
    const opts = Array.isArray(qrCfg.mount_options) ? qrCfg.mount_options : [];
    return opts.filter((m) => m.id !== "flat");
  }

  function isFullKitSelected() {
    const addons = getAddonOptions();
    return addons.length >= 2 && addons.every((m) => selectedMounts.has(m.id));
  }

  function getMountsExtra() {
    const addons = getAddonOptions();
    if (!selectedMounts.size) return 0;
    const sum = addons
      .filter((m) => selectedMounts.has(m.id))
      .reduce((acc, m) => acc + (Number(m.extra) || 0), 0);
    if (isFullKitSelected()) {
      const bundle = Number(qrCfg.full_kit_extra);
      if (Number.isFinite(bundle) && bundle > 0 && bundle < sum) return bundle;
    }
    return sum;
  }

  function getNfcExtra() {
    return nfcEnabled ? Math.max(0, Number(qrCfg.nfc_extra ?? 200) || 0) : 0;
  }

  function getMountsSummaryLabel() {
    if (!selectedMounts.size) {
      const flat = (qrCfg.mount_options || []).find((m) => m.id === "flat");
      return flat ? flat.label : "Плоская табличка";
    }
    const addons = getAddonOptions().filter((m) => selectedMounts.has(m.id));
    if (isFullKitSelected()) {
      return "Фулл комплект (подставка + отверстия + магниты)";
    }
    return addons.map((m) => m.label).join(" + ");
  }

  function getTotalPrice() {
    return Math.max(0, (Number(selectedSize?.price) || 0) + getMountsExtra() + getNfcExtra());
  }

  function getQrMeasuredLabel(sizeObj) {
    const baseCm = Math.max(1, Number(sizeObj?.cm) || 10);
    const caption = String(document.getElementById("qrCaption")?.value || "").trim();
    if (!caption) return `${baseCm}×${baseCm} см`;
    if (nfcEnabled && nfcOnly) {
      const hCm = Number((baseCm * (358 / 320)).toFixed(1));
      const fmt = (v) => v.toLocaleString("ru-RU", { maximumFractionDigits: 1 });
      return `${fmt(baseCm)}×${fmt(hCm)} см`;
    }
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
    const extras = getMountsExtra() + getNfcExtra();

    grid.innerHTML = sizes.map((s, i) => {
      const active = i === activeIdx;
      const shownPrice = (Number(s.price) || 0) + extras;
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
    const addons = getAddonOptions();
    const addonsSum = addons.reduce((acc, m) => acc + (Number(m.extra) || 0), 0);
    const fullPrice = Number(qrCfg.full_kit_extra) > 0 && Number(qrCfg.full_kit_extra) < addonsSum
      ? Number(qrCfg.full_kit_extra)
      : addonsSum;
    const fullActive = isFullKitSelected();

    const cards = mounts.map((m) => {
      const isFlat = m.id === "flat";
      const active = isFlat ? selectedMounts.size === 0 : selectedMounts.has(m.id);
      const extra = Number(m.extra) || 0;
      return `
        <button type="button" class="map-size-btn ${active ? "active" : ""}" aria-pressed="${active ? "true" : "false"}" data-qr-mount-id="${escapeHtml(m.id)}">
          <strong>${escapeHtml(m.label)}</strong>
          <span>${extra > 0 ? `+${extra.toLocaleString("ru-RU")} ${escapeHtml(currency)}` : "в цене"}</span>
        </button>
      `;
    });

    if (addons.length >= 2) {
      const save = addonsSum - fullPrice;
      cards.push(`
        <button type="button" class="map-size-btn qr-fullkit-btn ${fullActive ? "active" : ""}" aria-pressed="${fullActive ? "true" : "false"}" data-qr-mount-id="full">
          <strong>Фулл комплект (всё сразу)</strong>
          <span>+${fullPrice.toLocaleString("ru-RU")} ${escapeHtml(currency)}${save > 0 ? ` · выгода ${save} ${escapeHtml(currency)}` : ""}</span>
        </button>
      `);
    }

    grid.innerHTML = cards.join("");

    const nfcTag = document.getElementById("qrNfcPriceTag");
    if (nfcTag) {
      const ne = Math.max(0, Number(qrCfg.nfc_extra ?? 200) || 0);
      nfcTag.textContent = ne > 0 ? `+${ne.toLocaleString("ru-RU")} ${currency}` : "в цене";
    }
  }

  function updateSummary() {
    const box = document.getElementById("qrOrderSummary");
    const paramsBox = document.getElementById("qrParamsSummary");
    if (!box && !paramsBox) return;
    const total = getTotalPrice();
    const measuredLabel = getQrMeasuredLabel(selectedSize);
    const hasCaption = Boolean(String(document.getElementById("qrCaption")?.value || "").trim());
    const modeLabel = nfcEnabled ? (nfcOnly ? "Только NFC" : "QR + NFC") : "3D QR-код";
    const html = `
      <div class="order-summary-row">
        <span>Режим</span>
        <span>${escapeHtml(modeLabel)} · ${escapeHtml(TYPE_LABELS[activeType] || activeType)}</span>
      </div>
      <div class="order-summary-row">
        <span>Размер</span>
        <span>${escapeHtml(measuredLabel)}${hasCaption ? " (с подписью)" : ""}</span>
      </div>
      <div class="order-summary-row">
        <span>Крепление</span>
        <span>${escapeHtml(getMountsSummaryLabel())}</span>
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
    const btn = e.target.closest("[data-qr-mount-id]");
    if (!btn) return;
    const id = btn.dataset.qrMountId;
    if (id === "flat") {
      selectedMounts.clear();
    } else if (id === "full") {
      if (isFullKitSelected()) {
        selectedMounts.clear();
      } else {
        selectedMounts = new Set(getAddonOptions().map((m) => m.id));
      }
    } else {
      if (selectedMounts.has(id)) selectedMounts.delete(id);
      else selectedMounts.add(id);
    }
    renderMounts();
    renderPreviewAndMeta();
  });

  const nfcToggle = document.getElementById("qrNfcToggle");
  const nfcOnlyWrap = document.getElementById("qrNfcOnlyWrap");
  const nfcOnlyToggle = document.getElementById("qrNfcOnlyToggle");
  const nfcCard = document.getElementById("qrNfcCard");

  nfcToggle?.addEventListener("change", () => {
    nfcEnabled = Boolean(nfcToggle.checked);
    if (!nfcEnabled) {
      nfcOnly = false;
      if (nfcOnlyToggle) nfcOnlyToggle.checked = false;
    }
    if (nfcOnlyWrap) nfcOnlyWrap.hidden = !nfcEnabled;
    if (nfcCard) nfcCard.classList.toggle("is-active", nfcEnabled);
    renderPreviewAndMeta();
  });

  nfcOnlyToggle?.addEventListener("change", () => {
    nfcOnly = Boolean(nfcOnlyToggle.checked) && nfcEnabled;
    renderPreviewAndMeta();
  });

  // Checkout modal & Success modal
  const checkoutModal = document.getElementById("qrCheckoutModal");
  function openCheckoutModal() {
    const preAlert = document.getElementById("qrPreAlert");
    hideAlert(preAlert);
    if (!currentQrPayload || (!nfcOnly && !currentQrMatrix)) {
      showAlert(preAlert, "error", "Введите данные (ссылку, имя Wi-Fi, Telegram, телефон или текст).");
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

    if (!currentQrPayload || (!nfcOnly && !currentQrMatrix)) {
      showAlert(alertEl, "error", "Введите данные (ссылку, имя Wi-Fi, Telegram, телефон или текст).");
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
    const svgCompact = (!nfcOnly && currentQrMatrix)
      ? buildQrSvg(currentQrMatrix, codeColor.hex, baseColor.hex, caption, { compact: true })
      : buildNfcOnlySvg(codeColor.hex, baseColor.hex, caption, selectedMounts.has("holes"));
    const svgToSend = svgCompact.length <= 16000 ? svgCompact : "";

    const measuredLabel = getQrMeasuredLabel(selectedSize);
    const widthCm = Math.max(5, Number(selectedSize?.cm) || 10);
    const widthMm = Number((widthCm * 10).toFixed(1));
    const quiet = 3;
    const gridPx = ((currentQrMatrix ? currentQrMatrix.count : 25) + quiet * 2) * 10;
    const capPad = caption ? 42 : 0;
    const heightMm = Number((widthMm * ((gridPx + capPad) / gridPx)).toFixed(1));
    const mountIds = selectedMounts.size ? [...selectedMounts] : ["flat"];
    const mountId = isFullKitSelected() ? "full" : (mountIds.length === 1 ? mountIds[0] : mountIds.join("+"));
    const mountLabel = getMountsSummaryLabel();

    const qrOrderJson = {
      schema: "kontur3d.qr-order.v2",
      tool: "QRkontur",
      type: activeType,
      payload: currentQrPayload,
      caption,
      width_cm: widthCm,
      width_mm: widthMm,
      height_mm: heightMm,
      mount_id: mountId,
      mount_ids: mountIds,
      mount_label: mountLabel,
      nfc_enabled: nfcEnabled,
      nfc_only: nfcOnly,
      base_color: { name: baseColor.name, hex: baseColor.hex },
      qr_color: { name: codeColor.name, hex: codeColor.hex },
      matrix_count: currentQrMatrix ? currentQrMatrix.count : 0,
      price: total
    };
    const detailsLines = [
      `Режим: ${nfcEnabled ? (nfcOnly ? "Только NFC-табличка" : "3D QR-код + NFC-метка") : "3D QR-код"}`,
      `Тип данных: ${TYPE_LABELS[activeType] || activeType}`,
      `Содержимое: ${currentQrPayload}`,
      `Размер: ${measuredLabel}${caption ? " (увеличен под подпись)" : ""}`,
      `Крепление: ${mountLabel}${getMountsExtra() > 0 ? ` (+${getMountsExtra()} ${currency})` : ""}`,
      nfcEnabled ? `NFC-чип: NTAG215 (+${getNfcExtra()} ${currency})` : "",
      `Цвет основы: ${baseColor.name} (${baseColor.hex})`,
      `Цвет кода / акцента: ${codeColor.name} (${codeColor.hex})`,
      caption ? `Подпись: ${caption}` : "",
      currentQrMatrix && !nfcOnly ? `Матрица: ${currentQrMatrix.count}×${currentQrMatrix.count} модулей` : ""
    ].filter(Boolean).join("\n");

    const payload = {
      order_type: qrCfg.tool_name || "QRkontur",
      product_title: `${qrCfg.tool_name || "QRkontur"}${nfcEnabled ? " + NFC" : ""}: ${TYPE_LABELS[activeType] || activeType} (${measuredLabel})`,
      price: total,
      quantity: 1,
      material: "PLA / по согласованию",
      color: `Основа: ${baseColor.name} · Код: ${codeColor.name}`,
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
    submitBtn.textContent = "Отправляем заявку...";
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
  loadQrConfig();
})();
