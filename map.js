/**
 * Конструктор 3D-карты на базе OpenStreetMap + Leaflet.
 * Отправляет в Cloudflare Worker точный bbox (minLon,minLat,maxLon,maxLat),
 * а воркер прикрепляет файл map.osm прямо к заказу в Telegram (+ прямую ссылку).
 */
(function () {
  const cfg = window.SHOP_CONFIG || {};
  const workerUrl = String(cfg.TELEGRAM_WORKER_URL || "").trim();
  const isWorkerConfigured = /^https?:\/\//i.test(workerUrl);
  const currency = cfg.CURRENCY || "₽";
  const pageLoadedAt = Date.now();
  let lastOrderSentAt = 0;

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

  // Mobile menu toggle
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
  // COLOR DROPDOWN (synced with colors.json)
  // =========================================================
  let resetColorDropdown = () => {};
  async function initColorDropdown() {
    const wrap = document.querySelector("[data-map-color-dropdown]");
    const trigger = document.getElementById("mapColorTrigger");
    const menu = document.getElementById("mapColorMenu");
    const hiddenInput = document.getElementById("mapColor");
    const otherInput = document.getElementById("mapColorOther");
    const dotEl = trigger?.querySelector(".color-swatch-dot");
    const labelEl = trigger?.querySelector(".color-select-label");
    if (!wrap || !trigger || !menu || !labelEl || !dotEl) return;

    let colors = Array.isArray(cfg.FILAMENT_COLORS) ? [...cfg.FILAMENT_COLORS] : [];
    try {
      const resp = await fetch(`./colors.json?t=${Date.now()}`, { cache: "no-store" });
      if (resp.ok) {
        const parsed = await resp.json();
        if (Array.isArray(parsed) && parsed.length) colors = parsed;
      }
    } catch (_) {}

    menu.innerHTML = [
      ...colors.map((c) => `
        <button type="button" class="color-select-option" role="option" aria-selected="false" data-color-name="${escapeHtml(c.name)}" data-color-hex="${escapeHtml(c.hex)}">
          <span class="color-swatch-dot" style="background:${escapeHtml(c.hex)}" aria-hidden="true"></span>
          <span>${escapeHtml(c.name)}</span>
        </button>
      `),
      `<button type="button" class="color-select-option" role="option" aria-selected="false" data-color-other="1">
        <span class="color-swatch-dot color-dot-empty" aria-hidden="true"></span>
        <span>Другой цвет</span>
      </button>`
    ].join("");

    function reset() {
      if (hiddenInput) hiddenInput.value = "";
      if (otherInput) {
        otherInput.value = "";
        otherInput.style.display = "none";
        otherInput.required = false;
      }
      dotEl.className = "color-swatch-dot color-dot-empty";
      dotEl.style.background = "";
      labelEl.textContent = "Выберите цвет";
      labelEl.classList.add("is-placeholder");
      menu.querySelectorAll(".color-select-option").forEach((o) => {
        o.classList.remove("active");
        o.setAttribute("aria-selected", "false");
      });
    }
    resetColorDropdown = reset;

    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      const isOpen = trigger.getAttribute("aria-expanded") === "true";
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
      if (opt.dataset.colorOther) {
        if (hiddenInput) hiddenInput.value = otherInput?.value.trim() || "";
        dotEl.className = "color-swatch-dot color-dot-empty";
        dotEl.style.background = "";
        labelEl.textContent = "Другой цвет";
        labelEl.classList.remove("is-placeholder");
        if (otherInput) {
          otherInput.style.display = "";
          otherInput.required = false;
          otherInput.focus();
        }
      } else {
        const name = opt.dataset.colorName || "";
        const hex = opt.dataset.colorHex || "";
        if (hiddenInput) hiddenInput.value = name;
        dotEl.className = "color-swatch-dot";
        dotEl.style.background = hex;
        labelEl.textContent = name;
        labelEl.classList.remove("is-placeholder");
        if (otherInput) {
          otherInput.style.display = "none";
          otherInput.value = "";
        }
      }
      trigger.setAttribute("aria-expanded", "false");
      menu.hidden = true;
    });

    otherInput?.addEventListener("input", () => {
      if (hiddenInput) hiddenInput.value = otherInput.value.trim();
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("[data-map-color-dropdown]")) {
        trigger.setAttribute("aria-expanded", "false");
        menu.hidden = true;
      }
    });
  }

  // =========================================================
  // LEAFLET MAP, CONFIG (map-config.json) & GEODETIC SQUARE
  // =========================================================
  let mapCfg = {
    tool_name: "Skykontur",
    default_city: "Новосибирск",
    default_lat: 55.0302,
    default_lon: 82.9204,
    default_area_km: 1,
    area_multiplier: 1.5,
    area_presets_km: [0.5, 1, 1.5, 2, 3],
    warn_area_km: 2,
    summary_note: "Точную стоимость (с учётом рельефа и доставки) уточним после обработки заявки.",
    frame_sizes: [
      { label: "12×12 см", cm: 12, price: 990 },
      { label: "15×15 см", cm: 15, price: 1490 },
      { label: "20×20 см", cm: 20, price: 2290 },
      { label: "25×25 см", cm: 25, price: 3190 }
    ],
    prices_matrix: {}
  };

  function getPriceForSizeAndKm(sizeObj, km) {
    const label = String(sizeObj?.label || "");
    const basePrice = Math.max(0, Math.round(Number(sizeObj?.price) || 0));
    if (km === null) return basePrice;

    const presets = (Array.isArray(mapCfg.area_presets_km) && mapCfg.area_presets_km.length
      ? mapCfg.area_presets_km.map(Number).filter((n) => Number.isFinite(n) && n > 0)
      : [0.5, 1, 1.5, 2, 3]
    ).sort((a, b) => a - b);

    const stepIdx = presets.findIndex((p) => Math.abs(p - Number(km)) < 1e-6);
    const mult = Number(mapCfg.area_multiplier);
    if (stepIdx >= 0 && Number.isFinite(mult) && mult >= 1) {
      let cur = basePrice;
      for (let i = 1; i <= stepIdx; i++) {
        cur = Math.round(cur * mult);
      }
      return cur;
    }

    const matrixRow = mapCfg.prices_matrix && typeof mapCfg.prices_matrix === "object"
      ? mapCfg.prices_matrix[label]
      : null;
    if (matrixRow && typeof matrixRow === "object") {
      const matchEntry = Object.entries(matrixRow).find(([k]) => Math.abs(Number(k) - Number(km)) < 1e-6);
      if (matchEntry) {
        const val = Number(matchEntry[1]);
        if (Number.isFinite(val) && val >= 0) return Math.round(val);
      }
    }
    return basePrice;
  }

  const FREE_MIN_ZOOM = 2;
  const SELECTED_MIN_ZOOM = 11;

  // Initially no area preset is selected so users can freely pan and zoom out across the map
  let areaKm = null;
  let frameSize = mapCfg.frame_sizes[1] || mapCfg.frame_sizes[0];
  let lastPlaceName = mapCfg.default_city;

  const frameOverlay = document.getElementById("mapFrameOverlay");
  const frameBox = document.getElementById("mapFrameBox");
  const frameLabel = document.getElementById("mapFrameLabel");
  const coordsText = document.getElementById("mapCoordsText");
  const areaWarn = document.getElementById("mapAreaWarn");
  const osmPreviewLink = document.getElementById("mapOsmPreviewLink");
  const summaryBox = document.getElementById("mapOrderSummary");
  const paramsSummaryBox = document.getElementById("mapParamsSummary");

  const defaultCenter = [mapCfg.default_lat, mapCfg.default_lon];
  const mapEl = document.getElementById("cityMap");
  if (!mapEl || typeof window.L === "undefined") {
    if (mapEl) {
      mapEl.innerHTML = `<div style="padding: 32px; text-align: center; color: #595147;">Не удалось загрузить карту OpenStreetMap. Проверьте подключение к интернету и обновите страницу.</div>`;
    }
    return;
  }

  const map = window.L.map("cityMap", {
    center: defaultCenter,
    zoom: 12,
    minZoom: FREE_MIN_ZOOM,
    maxZoom: 18,
    zoomControl: true
  });

  window.L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
  }).addTo(map);

  function syncMinZoom() {
    map.setMinZoom(areaKm === null ? FREE_MIN_ZOOM : SELECTED_MIN_ZOOM);
  }

  function computeBbox() {
    const c = map.getCenter();
    const lat = c.lat;
    const lng = c.lng;
    const effectiveAreaKm = areaKm || 1;
    const mPerDegLat = 111320;
    const mPerDegLng = Math.max(1000, 111320 * Math.cos((lat * Math.PI) / 180));
    const halfM = (effectiveAreaKm * 1000) / 2;
    const halfLat = halfM / mPerDegLat;
    const halfLng = halfM / mPerDegLng;
    return {
      centerLat: lat,
      centerLng: lng,
      minLat: Math.max(-85, lat - halfLat),
      maxLat: Math.min(85, lat + halfLat),
      minLon: Math.max(-180, lng - halfLng),
      maxLon: Math.min(180, lng + halfLng)
    };
  }

  function formatKmLabel(km) {
    if (km < 1) return `${Math.round(km * 1000)} м`;
    return `${km.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} км`;
  }

  function fitMapToArea() {
    if (areaKm === null) return;
    const b = computeBbox();
    const bounds = window.L.latLngBounds([b.minLat, b.minLon], [b.maxLat, b.maxLon]);
    const size = map.getSize();
    const padX = Math.round(size.x * 0.14);
    const padY = Math.round(size.y * 0.14);
    map.fitBounds(bounds, { padding: [padY, padX], animate: true, maxZoom: 17 });
  }

  function updateFrameOverlay() {
    const c = map.getCenter();
    if (osmPreviewLink) {
      osmPreviewLink.href = `https://www.openstreetmap.org/#map=${map.getZoom()}/${c.lat.toFixed(5)}/${c.lng.toFixed(5)}`;
    }

    if (areaKm === null) {
      if (frameOverlay) frameOverlay.hidden = true;
      if (coordsText) {
        coordsText.textContent = `Центр: ${c.lat.toFixed(4)}, ${c.lng.toFixed(4)} · выберите охват на карте`;
      }
      if (areaWarn) areaWarn.hidden = true;
      updateSummary();
      return;
    }

    if (frameOverlay) frameOverlay.hidden = false;
    const b = computeBbox();
    if (frameBox) {
      const nePt = map.latLngToContainerPoint([b.maxLat, b.maxLon]);
      const swPt = map.latLngToContainerPoint([b.minLat, b.minLon]);
      const wPx = Math.max(8, Math.abs(nePt.x - swPt.x));
      const hPx = Math.max(8, Math.abs(swPt.y - nePt.y));
      frameBox.style.width = `${Math.round(wPx)}px`;
      frameBox.style.height = `${Math.round(hPx)}px`;
    }

    const sideStr = formatKmLabel(areaKm);
    if (frameLabel) frameLabel.textContent = `${sideStr} × ${sideStr}`;

    const sqKm = (areaKm * areaKm).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (coordsText) {
      coordsText.textContent = `Центр: ${b.centerLat.toFixed(4)}, ${b.centerLng.toFixed(4)} · ${sqKm} км²`;
    }

    if (areaWarn) {
      areaWarn.hidden = areaKm <= (Number(mapCfg.warn_area_km) || 2.0);
    }

    updateSummary();
  }

  function updateSummary() {
    if (!summaryBox && !paramsSummaryBox) return;
    const hasArea = areaKm !== null;
    const sideStr = hasArea ? formatKmLabel(areaKm) : "";
    const scaleNum = hasArea ? Math.round((areaKm * 1000 * 100) / frameSize.cm) : 0;
    const currentPrice = getPriceForSizeAndKm(frameSize, areaKm);
    const priceLabel = hasArea
      ? `${currentPrice.toLocaleString("ru-RU")} ${escapeHtml(currency)}`
      : `от ${currentPrice.toLocaleString("ru-RU")} ${escapeHtml(currency)}`;
    const html = `
      <div class="order-summary-row">
        <span>Участок на карте</span>
        <span>${hasArea ? `${escapeHtml(sideStr)} × ${escapeHtml(sideStr)}` : "Не выбран"}</span>
      </div>
      <div class="order-summary-row">
        <span>Модель</span>
        <span>${hasArea ? `${escapeHtml(frameSize.label)} (~1:${scaleNum.toLocaleString("ru-RU")})` : escapeHtml(frameSize.label)}</span>
      </div>
      <div class="order-summary-row order-summary-total">
        <span>${hasArea ? "Стоимость" : "Ориентировочно"}</span>
        <span>${priceLabel}</span>
      </div>
      <div class="order-summary-note">
        ${escapeHtml(mapCfg.summary_note || "Точную стоимость (с учётом рельефа и доставки) уточним после обработки заявки.")}
      </div>
    `;
    if (summaryBox) summaryBox.innerHTML = html;
    if (paramsSummaryBox) paramsSummaryBox.innerHTML = html;
  }

  function renderAreaPills() {
    const wrap = document.querySelector(".map-area-pills");
    if (!wrap) return;
    const presets = Array.isArray(mapCfg.area_presets_km) && mapCfg.area_presets_km.length
      ? mapCfg.area_presets_km.map(Number).filter((n) => n > 0)
      : [0.5, 1, 1.5, 2, 3];
    if (areaKm !== null && !presets.some((p) => Math.abs(p - areaKm) < 1e-6)) {
      areaKm = null;
    }
    wrap.innerHTML = presets
      .map((km) => {
        const active = areaKm !== null && Math.abs(km - areaKm) < 1e-6;
        return `<button type="button" class="filter-pill ${active ? "active" : ""}" data-area-km="${km}" role="radio" aria-checked="${active ? "true" : "false"}">${escapeHtml(formatKmLabel(km))}</button>`;
      })
      .join("");
  }

  function renderSizeButtons() {
    const grid = document.querySelector(".map-size-grid");
    const frameSizeInput = document.getElementById("mapFrameSize");
    if (!grid) return;
    const sizes = Array.isArray(mapCfg.frame_sizes) && mapCfg.frame_sizes.length
      ? mapCfg.frame_sizes
      : [{ label: "15×15 см", cm: 15, price: 1490 }];
    const currentIdx = sizes.findIndex((s) => s.label === frameSize.label);
    const activeIdx = currentIdx >= 0 ? currentIdx : (sizes.length > 1 ? 1 : 0);
    frameSize = sizes[activeIdx];
    if (frameSizeInput) frameSizeInput.value = frameSize.label;

    grid.innerHTML = sizes
      .map((s, idx) => {
        const active = idx === activeIdx;
        const unitPrice = getPriceForSizeAndKm(s, areaKm);
        const priceText = areaKm !== null
          ? `${unitPrice.toLocaleString("ru-RU")} ${escapeHtml(currency)}`
          : `от ${unitPrice.toLocaleString("ru-RU")} ${escapeHtml(currency)}`;
        return `
          <button type="button" class="map-size-btn ${active ? "active" : ""}" role="radio" aria-checked="${active ? "true" : "false"}" data-size-label="${escapeHtml(s.label)}" data-size-cm="${escapeHtml(s.cm)}" data-size-price="${escapeHtml(unitPrice)}">
            <strong>${escapeHtml(s.label)}</strong>
            <span>${priceText}</span>
          </button>
        `;
      })
      .join("");
  }

  async function loadMapConfig() {
    try {
      const resp = await fetch(`./map-config.json?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) return;
      const loaded = await resp.json();
      if (!loaded || typeof loaded !== "object") return;
      mapCfg = { ...mapCfg, ...loaded };
      if (mapCfg.default_city) lastPlaceName = String(mapCfg.default_city);
      if (mapCfg.tool_name) {
        const titleEl = document.querySelector(".map-hero-title");
        if (titleEl) titleEl.textContent = mapCfg.tool_name;
      }
      renderAreaPills();
      renderSizeButtons();
      if (Number.isFinite(Number(mapCfg.default_lat)) && Number.isFinite(Number(mapCfg.default_lon))) {
        map.setView([Number(mapCfg.default_lat), Number(mapCfg.default_lon)], 12, { animate: false });
      }
      syncMinZoom();
      if (areaKm !== null) fitMapToArea();
      updateFrameOverlay();
    } catch (_) {}
  }

  map.on("move zoom resize", updateFrameOverlay);
  setTimeout(() => {
    syncMinZoom();
    if (areaKm !== null) fitMapToArea();
    updateFrameOverlay();
  }, 80);

  // Delegated area preset buttons (clicking the active button toggles selection off)
  document.querySelector(".map-area-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-area-km]");
    if (!btn) return;
    const clickedKm = Number(btn.dataset.areaKm);
    if (!clickedKm) return;
    const alertEl = document.getElementById("mapOrderAlert");
    hideAlert(alertEl);
    hideAlert(document.getElementById("mapPreAlert"));

    areaKm = areaKm !== null && Math.abs(areaKm - clickedKm) < 1e-6 ? null : clickedKm;
    document.querySelectorAll("[data-area-km]").forEach((b) => {
      const km = Number(b.dataset.areaKm);
      const active = areaKm !== null && Math.abs(km - areaKm) < 1e-6;
      b.classList.toggle("active", active);
      b.setAttribute("aria-checked", active ? "true" : "false");
    });
    syncMinZoom();
    renderSizeButtons();
    if (areaKm !== null) {
      fitMapToArea();
    }
    updateFrameOverlay();
  });

  // Delegated model size preset buttons
  document.querySelector(".map-size-grid")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-size-label]");
    if (!btn) return;
    const frameSizeInput = document.getElementById("mapFrameSize");
    frameSize = {
      label: btn.dataset.sizeLabel || "15×15 см",
      cm: Number(btn.dataset.sizeCm) || 15,
      price: Number(btn.dataset.sizePrice) || 1490
    };
    if (frameSizeInput) frameSizeInput.value = frameSize.label;
    document.querySelectorAll("[data-size-label]").forEach((b) => {
      const active = b === btn;
      b.classList.toggle("active", active);
      b.setAttribute("aria-checked", active ? "true" : "false");
    });
    updateSummary();
  });

  // =========================================================
  // NOMINATIM SEARCH (city / street / landmark)
  // =========================================================
  const searchForm = document.getElementById("mapSearchForm");
  const searchInput = document.getElementById("mapSearchInput");
  const searchMenu = document.getElementById("mapSearchResults");
  const searchBtn = document.getElementById("mapSearchBtn");

  async function runMapSearch(query) {
    const q = String(query || "").trim();
    if (!q || !searchMenu) return;

    searchBtn.disabled = true;
    searchBtn.textContent = "Ищем...";
    searchMenu.hidden = false;
    searchMenu.innerHTML = `<div class="order-summary-note" style="padding: 10px 12px;">Поиск места на OpenStreetMap...</div>`;

    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=ru&q=${encodeURIComponent(q)}`;
      const resp = await fetch(url, { headers: { Accept: "application/json" } });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const results = await resp.json();

      if (!Array.isArray(results) || !results.length) {
        searchMenu.innerHTML = `<div class="order-summary-note" style="padding: 10px 12px;">Ничего не найдено. Попробуйте уточнить город или улицу.</div>`;
        return;
      }

      searchMenu.innerHTML = results
        .map((r) => {
          const title = r.name || String(r.display_name || "").split(",")[0] || q;
          const subtitle = String(r.display_name || "");
          return `
            <button type="button" class="color-select-option map-search-option" role="option" data-lat="${escapeHtml(r.lat)}" data-lon="${escapeHtml(r.lon)}" data-place="${escapeHtml(title)}">
              <span class="map-search-opt-title">${escapeHtml(title)}</span>
              <span class="map-search-opt-sub">${escapeHtml(subtitle)}</span>
            </button>
          `;
        })
        .join("");
    } catch (err) {
      console.error(err);
      searchMenu.innerHTML = `<div class="order-summary-note" style="padding: 10px 12px;">Поиск временно недоступен — можно просто переместить карту вручную.</div>`;
    } finally {
      searchBtn.disabled = false;
      searchBtn.textContent = "Найти";
    }
  }

  searchForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    runMapSearch(searchInput?.value);
  });

  searchMenu?.addEventListener("click", (e) => {
    const opt = e.target.closest("[data-lat]");
    if (!opt) return;
    const lat = Number(opt.dataset.lat);
    const lon = Number(opt.dataset.lon);
    lastPlaceName = opt.dataset.place || searchInput?.value || "Выбранный участок";
    if (searchInput) searchInput.value = lastPlaceName;
    searchMenu.hidden = true;
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      if (areaKm !== null) {
        map.setView([lat, lon], areaKm >= 2 ? 13 : 14, { animate: true });
        setTimeout(() => {
          fitMapToArea();
          updateFrameOverlay();
        }, 280);
      } else {
        map.setView([lat, lon], 13, { animate: true });
        setTimeout(updateFrameOverlay, 280);
      }
    }
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#mapSearchForm") && searchMenu) {
      searchMenu.hidden = true;
    }
  });

  // =========================================================
  // CHECKOUT MODAL & SUCCESS MODAL
  // =========================================================
  const checkoutModal = document.getElementById("mapCheckoutModal");
  function openCheckoutModal() {
    const preAlert = document.getElementById("mapPreAlert");
    hideAlert(preAlert);
    if (areaKm === null) {
      showAlert(preAlert, "error", "Выберите охват на карте (например, 500 м, 1 км или 2 км), чтобы выделить участок.");
      document.querySelector(".map-area-pills")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    hideAlert(document.getElementById("mapOrderAlert"));
    updateSummary();
    if (!checkoutModal) return;
    checkoutModal.classList.add("open");
    checkoutModal.setAttribute("aria-hidden", "false");
    setTimeout(() => document.getElementById("mapName")?.focus(), 40);
  }
  function closeCheckoutModal() {
    if (!checkoutModal) return;
    checkoutModal.classList.remove("open");
    checkoutModal.setAttribute("aria-hidden", "true");
  }
  document.getElementById("mapOpenCheckoutBtn")?.addEventListener("click", openCheckoutModal);
  document.getElementById("closeMapCheckoutModal")?.addEventListener("click", closeCheckoutModal);
  checkoutModal?.addEventListener("click", (e) => {
    if (e.target === checkoutModal) closeCheckoutModal();
  });

  function openSuccessModal() {
    const modal = document.getElementById("orderSuccessModal");
    if (!modal) return;
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
    window.K3D_METRIKA?.reachGoal("map_order_submit");
    document.getElementById("orderSuccessOkBtn")?.focus();
  }

  function closeSuccessModal() {
    const modal = document.getElementById("orderSuccessModal");
    if (!modal) return;
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
  }

  const successModal = document.getElementById("orderSuccessModal");
  document.getElementById("closeOrderSuccessModal")?.addEventListener("click", closeSuccessModal);
  document.getElementById("orderSuccessOkBtn")?.addEventListener("click", closeSuccessModal);
  successModal?.addEventListener("click", (e) => {
    if (e.target === successModal) closeSuccessModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeCheckoutModal();
      closeSuccessModal();
    }
  });

  // =========================================================
  // SUBMIT 3D MAP ORDER TO TELEGRAM WORKER
  // =========================================================
  const orderForm = document.getElementById("mapOrderForm");
  orderForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const alertEl = document.getElementById("mapOrderAlert");
    const submitBtn = document.getElementById("mapOrderSubmit");
    hideAlert(alertEl);

    if (areaKm === null) {
      showAlert(alertEl, "error", "Выберите охват на карте (например, 500 м, 1 км или 2 км), чтобы выделить участок.");
      document.querySelector(".map-area-pills")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    if (!isWorkerConfigured) {
      showAlert(alertEl, "error", "TELEGRAM_WORKER_URL не настроен в config.js.");
      return;
    }
    const now = Date.now();
    if (now - lastOrderSentAt < 15000) {
      showAlert(alertEl, "error", "Подождите 15 секунд перед повторной отправкой заявки.");
      return;
    }

    const fd = new FormData(orderForm);
    const b = computeBbox();
    const bboxStr = `${b.minLon.toFixed(6)},${b.minLat.toFixed(6)},${b.maxLon.toFixed(6)},${b.maxLat.toFixed(6)}`;
    const osmUrl = `https://www.openstreetmap.org/#map=${map.getZoom()}/${b.centerLat.toFixed(5)}/${b.centerLng.toFixed(5)}`;
    const downloadUrl = `https://api.openstreetmap.org/api/0.6/map?bbox=${bboxStr}`;
    const sideStr = formatKmLabel(areaKm);
    const inscription = String(document.getElementById("mapInscription")?.value || "").trim();
    const chosenColor = String(document.getElementById("mapColor")?.value || "").trim();
    const baseComment = String(fd.get("comment") || "").trim();
    const scaleNum = Math.round((areaKm * 1000 * 100) / frameSize.cm);

    const detailsLines = [
      `Место: ${lastPlaceName}`,
      `Участок: ${sideStr} × ${sideStr} (${(areaKm * areaKm).toFixed(2)} км²)`,
      `Размер модели: ${frameSize.label} (масштаб ~1:${scaleNum.toLocaleString("ru-RU")})`,
      inscription ? `Подпись на рамке: ${inscription}` : "",
      `Координаты (bbox): ${bboxStr}`,
      `Ссылка на карту: ${osmUrl}`,
      `Скачать map.osm: ${downloadUrl}`
    ].filter(Boolean).join("\n");

    const computedPrice = getPriceForSizeAndKm(frameSize, areaKm);

    const payload = {
      order_type: mapCfg.tool_name || "Skykontur",
      product_title: `${mapCfg.tool_name || "Skykontur"}: ${lastPlaceName} (${frameSize.label})`,
      price: computedPrice,
      quantity: 1,
      material: "PLA / по согласованию",
      color: chosenColor,
      customer_name: String(fd.get("customer_name") || "").trim(),
      customer_contact: String(fd.get("customer_contact") || "").trim(),
      details: detailsLines,
      customer_comment: baseComment,
      comment: [detailsLines, baseComment ? `Комментарий покупателя:\n${baseComment}` : ""].filter(Boolean).join("\n\n"),
      map_bbox: bboxStr,
      map_place: lastPlaceName,
      map_osm_url: osmUrl,
      map_area_km: areaKm,
      website: String(fd.get("website") || "").trim(),
      submitted_ms: Date.now() - pageLoadedAt
    };

    submitBtn.disabled = true;
    submitBtn.textContent = "Отправляем и готовим map.osm...";

    try {
      const resp = await fetch(workerUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data.error) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      lastOrderSentAt = Date.now();
      orderForm.reset();
      const inscEl = document.getElementById("mapInscription");
      if (inscEl) inscEl.value = "";
      resetColorDropdown();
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

  initColorDropdown();
  loadMapConfig();
  updateSummary();
})();
