(function () {
  const cfg = window.SHOP_CONFIG || {};
  const isWorkerConfigured = Boolean(cfg.TELEGRAM_WORKER_URL);

  // Festive placeholder illustration (shown until real photos are uploaded)
  function makeSvgThumb(label, category) {
    const red = "#b5122b";
    const gold = "#d9a441";
    const green = "#1f6b4a";

    function bauble(cx, cy, r, color) {
      return `
        <g transform="translate(${cx},${cy})">
          <rect x="${-r * 0.17}" y="${-r * 1.2}" width="${r * 0.34}" height="${r * 0.2}" rx="3" fill="${gold}"/>
          <circle cx="0" cy="${-r * 1.34}" r="${r * 0.1}" fill="none" stroke="${gold}" stroke-width="3"/>
          <circle r="${r}" fill="${color}"/>
          <ellipse rx="${r}" ry="${r * 0.32}" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>
          <ellipse rx="${r * 0.42}" ry="${r}" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>
          <path d="M ${-r * 0.55} ${-r * 0.35} A ${r * 0.7} ${r * 0.7} 0 0 1 ${-r * 0.15} ${-r * 0.7}" fill="none" stroke="rgba(255,255,255,0.65)" stroke-width="5" stroke-linecap="round"/>
        </g>`;
    }

    function snowflake(cx, cy, len) {
      let out = "";
      for (let i = 0; i < 6; i++) {
        const a = (i * 60 - 90) * Math.PI / 180;
        const ex = Math.cos(a) * len;
        const ey = Math.sin(a) * len;
        out += `<line x1="0" y1="0" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}"/>`;
        [0.5, 0.75].forEach((t) => {
          const bx = Math.cos(a) * len * t;
          const by = Math.sin(a) * len * t;
          [-1, 1].forEach((s) => {
            const ba = a + s * 0.62;
            const bl = len * 0.22;
            out += `<line x1="${bx.toFixed(1)}" y1="${by.toFixed(1)}" x2="${(bx + Math.cos(ba) * bl).toFixed(1)}" y2="${(by + Math.sin(ba) * bl).toFixed(1)}"/>`;
          });
        });
      }
      return `<g transform="translate(${cx},${cy})" stroke="${green}" stroke-width="6" stroke-linecap="round" fill="none">${out}</g>`;
    }

    function star(cx, cy, outer, inner, fill) {
      const pts = [];
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const a = (i * 36 - 90) * Math.PI / 180;
        pts.push(`${(cx + Math.cos(a) * r).toFixed(1)},${(cy + Math.sin(a) * r).toFixed(1)}`);
      }
      return `<polygon points="${pts.join(" ")}" fill="${fill}" stroke="${gold}" stroke-width="4" stroke-linejoin="round"/>`;
    }

    function tree(cx, cy) {
      return `
        <g transform="translate(${cx},${cy})" stroke-linejoin="round">
          <rect x="-14" y="82" width="28" height="30" fill="#7a4a2b"/>
          <polygon points="0,-100 62,-20 -62,-20" fill="${green}"/>
          <polygon points="0,-62 78,34 -78,34" fill="#25805a"/>
          <polygon points="0,-20 94,92 -94,92" fill="${green}"/>
          <polygon points="0,-130 9,-108 32,-108 14,-94 21,-72 0,-85 -21,-72 -14,-94 -32,-108 -9,-108" fill="${gold}"/>
          <circle cx="-30" cy="60" r="8" fill="${red}"/>
          <circle cx="34" cy="38" r="8" fill="${gold}"/>
          <circle cx="8" cy="76" r="7" fill="${red}"/>
        </g>`;
    }

    let art;
    switch (category) {
      case "Подвески":
        art = snowflake(300, 210, 110);
        break;
      case "Фигурки":
        art = tree(300, 210);
        break;
      case "Наборы":
        art = bauble(190, 235, 62, red) + bauble(300, 200, 78, gold) + bauble(412, 240, 60, green);
        break;
      case "Декор":
        art = star(300, 205, 118, 50, "#f6d58e");
        break;
      default:
        art = bauble(300, 222, 98, red);
    }

    const safeLabel = String(label || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450" viewBox="0 0 600 450">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#fff6e4"/>
          <stop offset="1" stop-color="#fbe9d0"/>
        </linearGradient>
      </defs>
      <rect width="600" height="450" fill="url(#bg)"/>
      ${art}
      <text x="300" y="418" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="15" fill="#8a7d68">${safeLabel}</text>
    </svg>`;
    return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
  }

  let allProducts = [];
  let activeCategory = "Все";
  let searchQuery = "";
  let sortMode = "default";
  let selectedProduct = null;
  let detailProduct = null;
  let detailGallery = [];
  let detailPhotoIdx = 0;
  let lastOrderSentAt = 0;
  const pageLoadedAt = Date.now();

  // =========================================================
  // FALLING SNOW OVERLAY
  // =========================================================
  function initSnow() {
    const canvas = document.getElementById("snowCanvas");
    if (!canvas) return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const ctx = canvas.getContext("2d");
    let w = 0;
    let h = 0;
    const flakes = [];

    function makeFlake(randomY) {
      const r = 0.8 + Math.random() * 2.4;
      return {
        x: Math.random() * w,
        y: randomY ? Math.random() * h : -6,
        r,
        vy: 0.3 + r * 0.26,
        drift: Math.random() * Math.PI * 2,
        sway: 0.25 + Math.random() * 0.7
      };
    }

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const target = Math.max(30, Math.min(90, Math.round(w / 15)));
      while (flakes.length < target) flakes.push(makeFlake(true));
      flakes.length = target;
    }

    function tick() {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
      ctx.shadowColor = "rgba(40, 70, 90, 0.35)";
      ctx.shadowBlur = 3;
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        f.drift += 0.012;
        f.x += Math.sin(f.drift) * f.sway * 0.6;
        f.y += f.vy;
        if (f.y > h + 6) {
          flakes[i] = makeFlake(false);
          continue;
        }
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
      requestAnimationFrame(tick);
    }

    window.addEventListener("resize", resize);
    resize();
    requestAnimationFrame(tick);
  }

  // =========================================================
  // INTERACTIVE 3D CHRISTMAS BAUBLE "PRINTING" ON HERO CANVAS
  // =========================================================
  function initHero3D() {
    const canvas = document.getElementById("hero3dCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const layerReadout = document.getElementById("heroLayerReadout");

    const R = 0.9;
    const RING_COUNT = 18;
    const MERIDIANS = 10;
    const SEGS = 36;
    const TWIST = 1.7;
    const PLATE_Y = 0.98;

    let rotY = 0.5;
    let rotX = 0.22;
    let targetRotX = 0.22;
    let isDragging = false;
    let lastX = 0;
    let lastY = 0;
    let phase = 0;

    canvas.addEventListener("pointerdown", (e) => {
      isDragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
    });
    window.addEventListener("pointerup", () => { isDragging = false; });
    window.addEventListener("pointermove", (e) => {
      if (isDragging) {
        rotY += (e.clientX - lastX) * 0.01;
        targetRotX = Math.max(-0.7, Math.min(0.9, targetRotX + (e.clientY - lastY) * 0.008));
        lastX = e.clientX;
        lastY = e.clientY;
      }
    });

    function project(x, y, z, w, h, scale) {
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const x1 = x * cosY - z * sinY;
      const z1 = x * sinY + z * cosY;

      const cosX = Math.cos(rotX);
      const sinX = Math.sin(rotX);
      const y2 = y * cosX - z1 * sinX;
      const z2 = y * sinX + z1 * cosX;

      const fov = 3.6;
      const perspective = fov / (fov + z2 + 1.4);
      return {
        x: w / 2 + x1 * scale * perspective,
        y: h * 0.53 + y2 * scale * perspective,
        z: z2
      };
    }

    function sphereAt(phi, theta, w, h, scale) {
      const y = -R * Math.cos(phi);
      const r = R * Math.sin(phi);
      return { y, pt: project(Math.cos(theta) * r, y, Math.sin(theta) * r, w, h, scale) };
    }

    function drawFrame(timeMs) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(280, Math.round(rect.width || 460));
      const h = Math.round(w * 0.78);
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      if (!isDragging) rotY += 0.006;
      rotX += (targetRotX - rotX) * 0.08;
      phase = (phase + 0.0022) % 1;

      // 85% of the cycle prints from bottom to top, 15% shows the finished ornament
      const progress = Math.min(1, phase / 0.85);
      const scanY = (R + 0.05) - progress * (2 * R + 0.1);
      const finished = progress >= 1;
      const scale = h * 0.33;

      if (layerReadout) {
        layerReadout.textContent = `Z: ${(progress * 100).toFixed(1).padStart(5, "0")} мм`;
      }

      // 1. Build plate grid
      ctx.strokeStyle = "rgba(232, 200, 116, 0.16)";
      ctx.lineWidth = 1;
      for (let g = -1.2; g <= 1.21; g += 0.4) {
        const a = project(g, PLATE_Y, -1.2, w, h, scale);
        const b = project(g, PLATE_Y, 1.2, w, h, scale);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        const c = project(-1.2, PLATE_Y, g, w, h, scale);
        const d = project(1.2, PLATE_Y, g, w, h, scale);
        ctx.beginPath();
        ctx.moveTo(c.x, c.y);
        ctx.lineTo(d.x, d.y);
        ctx.stroke();
      }

      // 2. X / Y / Z axes from the plate corner
      const origin = project(-1.2, PLATE_Y, -1.2, w, h, scale);
      const axX = project(-0.45, PLATE_Y, -1.2, w, h, scale);
      const axZ = project(-1.2, PLATE_Y, -0.45, w, h, scale);
      const axY = project(-1.2, PLATE_Y - 0.75, -1.2, w, h, scale);
      ctx.font = "10px ui-monospace, Menlo, Consolas, monospace";
      [
        { pt: axX, color: "rgba(255,255,255,0.45)", label: "X" },
        { pt: axZ, color: "rgba(196,214,203,0.65)", label: "Y" },
        { pt: axY, color: "rgba(246,213,142,0.9)", label: "Z" }
      ].forEach(({ pt, color, label }) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(origin.x, origin.y);
        ctx.lineTo(pt.x, pt.y);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fillText(label, pt.x + 4, pt.y + 3);
      });

      // 3. Latitude rings (the printed "layers" of the ornament)
      for (let i = 1; i < RING_COUNT; i++) {
        const phi = (i / RING_COUNT) * Math.PI;
        const y = -R * Math.cos(phi);
        const printed = y >= scanY;
        const active = !finished && Math.abs(y - scanY) < 0.11;
        ctx.beginPath();
        for (let s = 0; s <= 48; s++) {
          const theta = (s / 48) * Math.PI * 2;
          const r = R * Math.sin(phi);
          const pt = project(Math.cos(theta) * r, y, Math.sin(theta) * r, w, h, scale);
          if (s === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        if (active) {
          ctx.strokeStyle = "rgba(255, 236, 180, 0.98)";
          ctx.lineWidth = 2.2;
        } else if (printed) {
          ctx.strokeStyle = "rgba(246, 213, 142, 0.5)";
          ctx.lineWidth = 1.1;
        } else {
          ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
          ctx.lineWidth = 1;
        }
        ctx.stroke();
      }

      // 4. Twisted diamond lattice (two opposite spirals), batched into paths by colour + depth
      const paths = {
        redFront: new Path2D(), redBack: new Path2D(),
        goldFront: new Path2D(), goldBack: new Path2D(),
        ghostFront: new Path2D(), ghostBack: new Path2D()
      };
      for (let m = 0; m < MERIDIANS; m++) {
        for (const dir of [1, -1]) {
          const base = (m / MERIDIANS) * Math.PI * 2;
          let prev = null;
          for (let k = 0; k <= SEGS; k++) {
            const phi = (k / SEGS) * Math.PI;
            const theta = base + dir * TWIST * (phi - Math.PI / 2);
            const cur = sphereAt(phi, theta, w, h, scale);
            if (prev) {
              const midY = (cur.y + prev.y) / 2;
              const front = (cur.pt.z + prev.pt.z) / 2 < 0;
              const printed = midY >= scanY;
              const key = printed
                ? (dir > 0 ? "red" : "gold") + (front ? "Front" : "Back")
                : "ghost" + (front ? "Front" : "Back");
              paths[key].moveTo(prev.pt.x, prev.pt.y);
              paths[key].lineTo(cur.pt.x, cur.pt.y);
            }
            prev = cur;
          }
        }
      }
      const style = (path, color, width) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke(path);
      };
      style(paths.ghostBack, "rgba(255, 255, 255, 0.04)", 1);
      style(paths.redBack, "rgba(255, 110, 125, 0.22)", 1);
      style(paths.goldBack, "rgba(246, 213, 142, 0.2)", 1);
      style(paths.ghostFront, "rgba(255, 255, 255, 0.11)", 1);
      style(paths.redFront, "rgba(255, 105, 122, 0.92)", 1.5);
      style(paths.goldFront, "rgba(246, 213, 142, 0.85)", 1.5);

      // 5. Gold cap and hanging loop (printed last, at the very top)
      const capRings = [{ y: -R - 0.03, r: 0.2 }, { y: -R - 0.13, r: 0.2 }, { y: -R - 0.17, r: 0.15 }];
      capRings.forEach(({ y, r }) => {
        const printed = y >= scanY;
        ctx.beginPath();
        for (let s = 0; s <= 28; s++) {
          const theta = (s / 28) * Math.PI * 2;
          const pt = project(Math.cos(theta) * r, y, Math.sin(theta) * r, w, h, scale);
          if (s === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.strokeStyle = printed ? "rgba(246, 213, 142, 0.95)" : "rgba(255, 255, 255, 0.12)";
        ctx.lineWidth = printed ? 1.8 : 1;
        ctx.stroke();
      });

      const loopPrinted = -R - 0.3 >= scanY;
      ctx.beginPath();
      for (let s = 0; s <= 24; s++) {
        const t = (s / 24) * Math.PI * 2;
        const pt = project(Math.cos(t) * 0.1, -R - 0.29 + Math.sin(t) * 0.11, 0, w, h, scale);
        if (s === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.strokeStyle = loopPrinted ? "rgba(246, 213, 142, 0.95)" : "rgba(255, 255, 255, 0.12)";
      ctx.lineWidth = loopPrinted ? 2 : 1;
      ctx.stroke();

      if (finished) {
        const s1 = project(0, -R - 0.4, 0, w, h, scale);
        const s2 = project(0, -R - 1.1, 0, w, h, scale);
        ctx.strokeStyle = "rgba(246, 213, 142, 0.5)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(s2.x, s2.y);
        ctx.stroke();
      }

      // 6. Glowing nozzle dot orbiting the active layer
      if (!finished) {
        const ratio = Math.max(0, Math.min(0.97, Math.abs(scanY) / R));
        const activeR = R * Math.sqrt(1 - ratio * ratio);
        const ang = phase * Math.PI * 22;
        const nozzle = project(Math.cos(ang) * activeR, scanY, Math.sin(ang) * activeR, w, h, scale);
        ctx.fillStyle = "#fff1c4";
        ctx.shadowColor = "#f6d58e";
        ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.arc(nozzle.x, nozzle.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      }

      // 7. Twinkling sparkles around the ornament
      const t = (timeMs || 0) / 1000;
      [
        { x: 0.14, y: 0.2, s: 7, o: 0 },
        { x: 0.86, y: 0.3, s: 9, o: 1.6 },
        { x: 0.8, y: 0.8, s: 6, o: 3.1 },
        { x: 0.18, y: 0.76, s: 8, o: 4.4 }
      ].forEach(({ x, y, s, o }) => {
        const a = 0.25 + 0.75 * Math.abs(Math.sin(t * 1.4 + o));
        const cx = w * x;
        const cy = h * y;
        ctx.strokeStyle = `rgba(255, 236, 180, ${a.toFixed(2)})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(cx - s, cy);
        ctx.lineTo(cx + s, cy);
        ctx.moveTo(cx, cy - s);
        ctx.lineTo(cx, cy + s);
        ctx.stroke();
      });

      requestAnimationFrame(drawFrame);
    }

    requestAnimationFrame(drawFrame);
  }

  // =========================================================
  // STOREFRONT HELPERS
  // =========================================================
  function initBranding() {
    if (cfg.SHOP_NAME) {
      document.title = `${cfg.SHOP_NAME} — ёлочные игрушки, напечатанные на 3D-принтере`;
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
    if (yearEl) yearEl.textContent = new Date().getFullYear();

    const footerTg = document.getElementById("footerTelegram");
    if (footerTg && cfg.TELEGRAM_CONTACT && cfg.TELEGRAM_CONTACT !== "@your_friend_telegram") {
      const handle = cfg.TELEGRAM_CONTACT.replace(/^@/, "");
      footerTg.innerHTML = `Telegram: <a href="https://t.me/${encodeURIComponent(handle)}" target="_blank" rel="noopener" style="color: var(--color-link-mint); text-decoration: underline;">@${escapeHtml(handle)}</a>`;
    }
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatPrice(value) {
    const num = Number(value) || 0;
    return `${num.toLocaleString("ru-RU")} ${cfg.CURRENCY || "₽"}`;
  }

  function formatDimensions(p) {
    const x = Number(p.dim_x);
    const y = Number(p.dim_y);
    const z = Number(p.dim_z);
    if (x > 0 && y > 0 && z > 0) {
      return `${x} × ${y} × ${z} мм`;
    }
    return p.dimensions || "";
  }

  function getProductPhotos(p) {
    const list = [];
    if (Array.isArray(p.images)) {
      p.images.forEach((url) => {
        if (url && !list.includes(url)) list.push(url);
      });
    }
    if (p.image_url && !list.includes(p.image_url)) {
      list.unshift(p.image_url);
    }
    if (!list.length) {
      list.push(makeSvgThumb(p.material || "3D-печать", p.category));
    }
    return list;
  }

  async function loadCategories() {
    const wrap = document.getElementById("categoryFilters");
    if (!wrap) return;
    let cats = ["Шары", "Подвески", "Фигурки", "Наборы", "Декор"];
    try {
      const resp = await fetch(`./categories.json?v=${Date.now()}`, { cache: "no-store" });
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data) && data.length) {
          cats = data.map((c) => String(c || "").trim()).filter(Boolean);
        }
      }
    } catch (_) {}

    const allCats = ["Все", ...cats];
    if (!allCats.includes(activeCategory)) activeCategory = "Все";

    wrap.innerHTML = allCats
      .map((c) => `<button type="button" class="filter-pill ${c === activeCategory ? "active" : ""}" data-category="${escapeHtml(c)}">${escapeHtml(c)}</button>`)
      .join("");
  }

  async function loadProducts() {
    const grid = document.getElementById("productGrid");
    if (!grid) return;

    grid.innerHTML = `<div class="empty-state">Загружаем каталог...</div>`;
    try {
      const resp = await fetch(`./products.json?v=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      allProducts = Array.isArray(data) ? data : [];
      renderProducts();
      openItemFromUrl();
    } catch (err) {
      console.error("Failed to load products.json:", err);
      grid.innerHTML = `<div class="empty-state">Не удалось загрузить каталог. Попробуйте обновить страницу.</div>`;
    }
  }

  function renderProducts() {
    const grid = document.getElementById("productGrid");
    const countEl = document.getElementById("catalogCount");
    if (!grid) return;

    const q = searchQuery.trim().toLowerCase();
    const filtered = allProducts.filter((p) => {
      const matchCat = activeCategory === "Все" || (p.category || "Декор") === activeCategory;
      const hay = `${p.title} ${p.description} ${p.material} ${p.category} ${formatDimensions(p)}`.toLowerCase();
      const matchQuery = !q || hay.includes(q);
      return matchCat && matchQuery;
    });

    if (sortMode === "price_asc") {
      filtered.sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));
    } else if (sortMode === "price_desc") {
      filtered.sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
    } else if (sortMode === "in_stock") {
      filtered.sort((a, b) => Number(b.in_stock !== false) - Number(a.in_stock !== false));
    }

    if (countEl) {
      countEl.textContent = `Показано: ${filtered.length}`;
    }

    if (!filtered.length) {
      grid.innerHTML = `<div class="empty-state">По вашему фильтру пока нет товаров. Попробуйте выбрать другую категорию или закажите печать своей модели ниже.</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((p) => {
        const photos = getProductPhotos(p);
        const imgSrc = photos[0];
        const stockTag = p.in_stock === false
          ? `<span class="pill-tag-shade">Под заказ</span>`
          : `<span class="pill-tag-mint">В наличии</span>`;
        const photoCountTag = photos.length > 1
          ? `<span class="pill-tag-shade" style="background: rgba(0,0,0,0.72); color: #fff;">${photos.length} фото</span>`
          : "";
        const dims = formatDimensions(p);
        const metaParts = [p.category, p.material, dims].filter(Boolean).join(" · ");

        return `
          <article class="product-card" data-open-id="${escapeHtml(p.id)}">
            <div class="product-media">
              <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(p.title)}" loading="lazy" />
              <div class="product-badge-wrap">${stockTag}${photoCountTag}</div>
            </div>
            <div class="product-body">
              <div class="product-meta">${escapeHtml(metaParts)}</div>
              <h3 class="product-title">${escapeHtml(p.title)}</h3>
              <p class="product-desc">${escapeHtml(p.description || "")}</p>
              <div class="product-footer">
                <div class="product-price">${formatPrice(p.price)}</div>
                <div style="display: flex; gap: 6px;">
                  <button type="button" class="btn btn-outline-light btn-sm" data-open-id="${escapeHtml(p.id)}">
                    Подробнее
                  </button>
                  <button type="button" class="btn btn-primary-pill btn-sm" data-order-id="${escapeHtml(p.id)}">
                    Заказать
                  </button>
                </div>
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  // =========================================================
  // PRODUCT DETAIL MODAL & PHOTO GALLERY
  // =========================================================
  function renderDetailPhoto() {
    const mainImg = document.getElementById("detailMainImg");
    const thumbsWrap = document.getElementById("detailThumbs");
    const prevBtn = document.getElementById("galleryPrev");
    const nextBtn = document.getElementById("galleryNext");

    if (!detailGallery.length) return;
    mainImg.src = detailGallery[detailPhotoIdx];
    mainImg.alt = detailProduct ? detailProduct.title : "";

    const hasMultiple = detailGallery.length > 1;
    prevBtn.style.display = hasMultiple ? "flex" : "none";
    nextBtn.style.display = hasMultiple ? "flex" : "none";

    if (hasMultiple) {
      thumbsWrap.innerHTML = detailGallery
        .map((url, idx) => `
          <button type="button" class="detail-thumb-btn ${idx === detailPhotoIdx ? "active" : ""}" data-thumb-idx="${idx}">
            <img src="${escapeHtml(url)}" alt="Фото ${idx + 1}" />
          </button>
        `)
        .join("");
    } else {
      thumbsWrap.innerHTML = "";
    }
  }

  function setItemUrlParam(id) {
    try {
      const url = new URL(window.location.href);
      if (id) url.searchParams.set("item", id);
      else url.searchParams.delete("item");
      window.history.replaceState({}, "", url.toString());
    } catch (_) {
      // Ignore history errors on file://
    }
  }

  function openItemFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const itemId = params.get("item");
      if (!itemId) return;
      const found = allProducts.find((p) => String(p.id) === String(itemId));
      if (found) openDetailModal(found);
    } catch (_) {}
  }

  async function initColorPalettes() {
    let colors = Array.isArray(cfg.FILAMENT_COLORS) && cfg.FILAMENT_COLORS.length
      ? cfg.FILAMENT_COLORS
      : [
          { name: "Чёрный матовый", hex: "#18181b" },
          { name: "Белый", hex: "#f4f4f5" },
          { name: "Серый графит", hex: "#52525b" },
          { name: "Мятный", hex: "#86efac" }
        ];

    try {
      const resp = await fetch(`./colors.json?v=${Date.now()}`, { cache: "no-store" });
      if (resp.ok) {
        const remote = await resp.json();
        if (Array.isArray(remote) && remote.length) colors = remote;
      }
    } catch (_) {
      // Fallback to config.js FILAMENT_COLORS
    }

    document.querySelectorAll("[data-color-target]").forEach((wrap) => {
      const targetId = wrap.dataset.colorTarget;
      wrap.innerHTML = colors
        .map((c) => `
          <button type="button" class="color-swatch" data-color-name="${escapeHtml(c.name)}">
            <span class="color-swatch-dot" style="background:${escapeHtml(c.hex)}"></span>
            <span>${escapeHtml(c.name)}</span>
          </button>
        `)
        .join("");

      wrap.addEventListener("click", (e) => {
        const btn = e.target.closest(".color-swatch");
        if (!btn) return;
        const input = document.getElementById(targetId);
        wrap.querySelectorAll(".color-swatch").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        if (input) input.value = btn.dataset.colorName;
      });
    });
  }

  function openDetailModal(product) {
    detailProduct = product;
    detailGallery = getProductPhotos(product);
    detailPhotoIdx = 0;

    document.getElementById("detailBadges").innerHTML = `
      <span class="${product.in_stock === false ? "pill-tag-shade" : "pill-tag-mint"}">
        ${product.in_stock === false ? "Под заказ" : "В наличии"}
      </span>
      <span class="pill-tag-shade">${escapeHtml(product.category || "Декор")}</span>
    `;
    document.getElementById("detailTitle").textContent = product.title || "";
    document.getElementById("detailPrice").textContent = formatPrice(product.price);
    document.getElementById("detailDesc").textContent = product.description || "Описание не указано.";
    document.getElementById("detailDims").textContent = formatDimensions(product) || "По запросу";
    document.getElementById("detailMaterial").textContent = product.material || "PLA / PETG";
    document.getElementById("detailCategory").textContent = product.category || "—";
    document.getElementById("detailStock").textContent = product.in_stock === false ? "Печать под заказ (1–3 дня)" : "В наличии";

    const shareBtn = document.getElementById("detailShareBtn");
    if (shareBtn) shareBtn.textContent = "Поделиться";

    renderDetailPhoto();
    setItemUrlParam(product.id);

    const modal = document.getElementById("detailModal");
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeDetailModal() {
    const modal = document.getElementById("detailModal");
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
    setItemUrlParam(null);
  }

  // =========================================================
  // ORDER MODAL
  // =========================================================
  function openOrderModal(product) {
    selectedProduct = product;
    const modal = document.getElementById("orderModal");
    const summary = document.getElementById("modalProductSummary");
    const alertEl = document.getElementById("productOrderAlert");
    const form = document.getElementById("productOrderForm");

    if (form) form.reset();
    if (alertEl) {
      alertEl.className = "alert";
      alertEl.textContent = "";
    }

    // Pre-select matching material based on product's default material
    const matSelect = document.getElementById("orderMaterial");
    if (matSelect) {
      const mat = String(product.material || "").toLowerCase();
      if (mat.includes("фотополимер") || mat.includes("sla") || mat.includes("смола")) {
        matSelect.value = "Фотополимер (высокая детализация)";
      } else if (mat.includes("silk") || mat.includes("шёлк") || mat.includes("шелк")) {
        matSelect.value = "Silk PLA (глянец, металлик)";
      } else if (mat.includes("abs") || mat.includes("asa")) {
        matSelect.value = "ABS / ASA (термостойкий)";
      } else if (mat.includes("petg")) {
        matSelect.value = "PETG (прочные детали)";
      } else {
        matSelect.value = "PLA (шары, фигурки)";
      }
    }

    const imgSrc = getProductPhotos(product)[0];
    const dims = formatDimensions(product);
    summary.innerHTML = `
      <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(product.title)}" />
      <div>
        <div style="font-weight: 600; font-size: 15px;">${escapeHtml(product.title)}</div>
        <div style="font-size: 13px; color: var(--color-shade-50);">
          ${escapeHtml([product.material, dims].filter(Boolean).join(" · "))} · <strong>${formatPrice(product.price)}</strong>
        </div>
      </div>
    `;

    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeOrderModal() {
    const modal = document.getElementById("orderModal");
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
    selectedProduct = null;
  }

  // Combines the optional ornament inscription with the customer's comment
  function composeComment(fd) {
    const inscription = String(fd.get("inscription") || "").trim();
    const base = String(fd.get("comment") || "").trim();
    if (!inscription) return base;
    return `Надпись на игрушке: ${inscription}${base ? "\n" + base : ""}`;
  }

  async function submitOrder(payload) {
    if (!isWorkerConfigured) {
      throw new Error("TELEGRAM_WORKER_URL не настроен в config.js");
    }

    // Client-side cooldown (15s) to prevent accidental double-clicks or spam
    const now = Date.now();
    if (now - lastOrderSentAt < 15000) {
      throw new Error("COOLDOWN");
    }

    // If honeypot was filled by a bot, silently pretend it succeeded
    if (payload.website) {
      return true;
    }

    const resp = await fetch(cfg.TELEGRAM_WORKER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        submitted_ms: now - pageLoadedAt
      })
    });
    if (!resp.ok) {
      throw new Error(`Ошибка сервера уведомлений (HTTP ${resp.status})`);
    }
    lastOrderSentAt = now;
    return true;
  }

  function showAlert(el, type, text) {
    el.className = `alert show alert-${type}`;
    el.textContent = text;
  }

  function bindEvents() {
    const filtersWrap = document.getElementById("categoryFilters");
    if (filtersWrap) {
      filtersWrap.addEventListener("click", (e) => {
        const btn = e.target.closest(".filter-pill");
        if (!btn) return;
        filtersWrap.querySelectorAll(".filter-pill").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        activeCategory = btn.dataset.category;
        renderProducts();
      });
    }

    const searchInput = document.getElementById("searchInput");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        searchQuery = e.target.value;
        renderProducts();
      });
    }

    const sortSelect = document.getElementById("sortSelect");
    if (sortSelect) {
      sortSelect.addEventListener("change", (e) => {
        sortMode = e.target.value;
        renderProducts();
      });
    }

    // Product Grid clicks: Order button vs Card / Details
    const grid = document.getElementById("productGrid");
    if (grid) {
      grid.addEventListener("click", (e) => {
        const orderBtn = e.target.closest("[data-order-id]");
        if (orderBtn) {
          e.stopPropagation();
          const product = allProducts.find((p) => String(p.id) === String(orderBtn.dataset.orderId));
          if (product) openOrderModal(product);
          return;
        }
        const card = e.target.closest("[data-open-id]");
        if (card) {
          const product = allProducts.find((p) => String(p.id) === String(card.dataset.openId));
          if (product) openDetailModal(product);
        }
      });
    }

    // Detail Modal controls
    const closeDetailBtn = document.getElementById("closeDetailModal");
    const detailModal = document.getElementById("detailModal");
    if (closeDetailBtn) closeDetailBtn.addEventListener("click", closeDetailModal);
    if (detailModal) {
      detailModal.addEventListener("click", (e) => {
        if (e.target === detailModal) closeDetailModal();
      });
    }

    document.getElementById("galleryPrev")?.addEventListener("click", () => {
      if (!detailGallery.length) return;
      detailPhotoIdx = (detailPhotoIdx - 1 + detailGallery.length) % detailGallery.length;
      renderDetailPhoto();
    });

    document.getElementById("galleryNext")?.addEventListener("click", () => {
      if (!detailGallery.length) return;
      detailPhotoIdx = (detailPhotoIdx + 1) % detailGallery.length;
      renderDetailPhoto();
    });

    document.getElementById("detailThumbs")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-thumb-idx]");
      if (!btn) return;
      detailPhotoIdx = Number(btn.dataset.thumbIdx) || 0;
      renderDetailPhoto();
    });

    document.getElementById("detailOrderBtn")?.addEventListener("click", () => {
      const p = detailProduct;
      closeDetailModal();
      if (p) openOrderModal(p);
    });

    document.getElementById("detailShareBtn")?.addEventListener("click", async () => {
      if (!detailProduct) return;
      const shareBtn = document.getElementById("detailShareBtn");
      const url = new URL(window.location.href);
      url.searchParams.set("item", detailProduct.id);
      const link = url.toString();
      try {
        await navigator.clipboard.writeText(link);
        shareBtn.textContent = "Скопировано ✓";
      } catch (_) {
        window.prompt("Скопируйте ссылку на товар:", link);
      }
      setTimeout(() => {
        if (shareBtn) shareBtn.textContent = "Поделиться";
      }, 2200);
    });

    // Order Modal controls
    const closeBtn = document.getElementById("closeOrderModal");
    const modal = document.getElementById("orderModal");
    if (closeBtn) closeBtn.addEventListener("click", closeOrderModal);
    if (modal) {
      modal.addEventListener("click", (e) => {
        if (e.target === modal) closeOrderModal();
      });
    }
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeDetailModal();
        closeOrderModal();
      }
    });

    const productOrderForm = document.getElementById("productOrderForm");
    if (productOrderForm) {
      productOrderForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!selectedProduct) return;

        const submitBtn = document.getElementById("productOrderSubmit");
        const alertEl = document.getElementById("productOrderAlert");
        const fd = new FormData(productOrderForm);

        const dims = formatDimensions(selectedProduct);
        const payload = {
          order_type: "Каталог",
          product_title: dims ? `${selectedProduct.title} (${dims})` : selectedProduct.title,
          price: Number(selectedProduct.price) || 0,
          quantity: Number(fd.get("quantity")) || 1,
          material: String(fd.get("material") || selectedProduct.material || ""),
          color: String(fd.get("color") || "").trim(),
          customer_name: String(fd.get("customer_name") || "").trim(),
          customer_contact: String(fd.get("customer_contact") || "").trim(),
          comment: composeComment(fd),
          website: String(fd.get("website") || "").trim()
        };

        submitBtn.disabled = true;
        submitBtn.textContent = "Отправляем...";

        try {
          await submitOrder(payload);
          showAlert(alertEl, "success", "Заказ отправлен! Мастер получил уведомление в Telegram и скоро свяжется с вами.");
          productOrderForm.reset();
          document.querySelectorAll('[data-color-target="orderColor"] .color-swatch').forEach((b) => b.classList.remove("active"));
        } catch (err) {
          console.error(err);
          const msg = err.message === "COOLDOWN"
            ? "Подождите 15 секунд перед повторной отправкой заявки."
            : "Не удалось отправить заказ. Попробуйте ещё раз чуть позже.";
          showAlert(alertEl, "error", msg);
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = "Подтвердить заказ";
        }
      });
    }

    const customForm = document.getElementById("customOrderForm");
    if (customForm) {
      customForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const submitBtn = document.getElementById("customOrderSubmit");
        const alertEl = document.getElementById("customOrderAlert");
        const fd = new FormData(customForm);

        const payload = {
          order_type: "Печать на заказ",
          product_title: "Индивидуальная 3D-печать",
          price: 0,
          quantity: 1,
          material: String(fd.get("material") || ""),
          color: String(fd.get("color") || "").trim(),
          customer_name: String(fd.get("customer_name") || "").trim(),
          customer_contact: String(fd.get("customer_contact") || "").trim(),
          comment: composeComment(fd),
          website: String(fd.get("website") || "").trim()
        };

        submitBtn.disabled = true;
        submitBtn.textContent = "Отправляем...";

        try {
          await submitOrder(payload);
          showAlert(alertEl, "success", "Заявка отправлена в Telegram! Мы рассчитаем стоимость и ответим вам.");
          customForm.reset();
          document.querySelectorAll('[data-color-target="customColor"] .color-swatch').forEach((b) => b.classList.remove("active"));
        } catch (err) {
          console.error(err);
          const msg = err.message === "COOLDOWN"
            ? "Подождите 15 секунд перед повторной отправкой заявки."
            : "Не удалось отправить заявку. Попробуйте ещё раз чуть позже.";
          showAlert(alertEl, "error", msg);
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = "Отправить заявку в Telegram";
        }
      });
    }
  }

  // =========================================================
  // INTERACTIVE DOT-MATRIX WORDMARK (REFOLD-STYLE PARTICLES)
  // =========================================================
  function initBrandDots() {
    const canvas = document.getElementById("brandDotsCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const text = (cfg.SHOP_NAME || "LAYER 3D").toUpperCase();

    let w = 0;
    let h = 0;
    let particles = [];
    let ambient = [];
    let isVisible = true;

    const pointer = { x: -9999, y: -9999, vx: 0, vy: 0, active: false };

    function buildParticles() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      w = Math.max(300, Math.round(rect.width || 1100));
      h = Math.max(120, Math.round(rect.height || 220));
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Render wordmark onto offscreen canvas to sample dot grid
      const off = document.createElement("canvas");
      off.width = w;
      off.height = h;
      const octx = off.getContext("2d");

      let fontSize = Math.min(h * 0.84, w / Math.max(4, text.length * 0.66));
      octx.font = `900 ${Math.round(fontSize)}px Inter, "Arial Black", Arial, sans-serif`;
      const measured = octx.measureText(text).width;
      if (measured > w * 0.92) {
        fontSize = fontSize * ((w * 0.92) / measured);
        octx.font = `900 ${Math.round(fontSize)}px Inter, "Arial Black", Arial, sans-serif`;
      }

      octx.fillStyle = "#ffffff";
      octx.textAlign = "center";
      octx.textBaseline = "middle";
      octx.fillText(text, w / 2, h / 2 + fontSize * 0.04);

      const imgData = octx.getImageData(0, 0, w, h).data;
      const step = w < 640 ? 4 : 6;
      const dotR = w < 640 ? 1.35 : 1.95;

      particles = [];
      for (let y = Math.floor(step / 2); y < h; y += step) {
        for (let x = Math.floor(step / 2); x < w; x += step) {
          const alpha = imgData[(y * w + x) * 4 + 3];
          if (alpha > 128) {
            particles.push({
              ox: x,
              oy: y,
              x,
              y,
              vx: 0,
              vy: 0,
              r: dotR,
              phase: Math.random() * Math.PI * 2
            });
          }
        }
      }

      ambient = [];
      for (let i = 0; i < 24; i++) {
        ambient.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: 0.7 + Math.random() * 1.1,
          phase: Math.random() * Math.PI * 2
        });
      }
    }

    function updatePointer(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const nx = clientX - rect.left;
      const ny = clientY - rect.top;
      if (pointer.active) {
        pointer.vx = nx - pointer.x;
        pointer.vy = ny - pointer.y;
      }
      pointer.x = nx;
      pointer.y = ny;
      pointer.active = true;
    }

    canvas.addEventListener("pointermove", (e) => updatePointer(e.clientX, e.clientY));
    canvas.addEventListener("pointerdown", (e) => updatePointer(e.clientX, e.clientY));
    canvas.addEventListener("pointerleave", () => {
      pointer.active = false;
      pointer.x = -9999;
      pointer.y = -9999;
      pointer.vx = 0;
      pointer.vy = 0;
    });

    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((entries) => {
        isVisible = entries[0].isIntersecting;
      }, { threshold: 0.01 });
      io.observe(canvas);
    }

    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(buildParticles, 150);
    });

    function animate(now) {
      if (isVisible) {
        ctx.clearRect(0, 0, w, h);
        const t = (now || 0) * 0.0015;

        // Ambient floating stardust dots
        for (let i = 0; i < ambient.length; i++) {
          const s = ambient[i];
          const a = 0.16 + 0.32 * Math.abs(Math.sin(t + s.phase));
          ctx.fillStyle = `rgba(246, 213, 142, ${a.toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
          ctx.fill();
        }

        const radius = w < 640 ? 68 : 112;
        const radiusSq = radius * radius;
        const spring = 0.085;
        const damping = 0.84;

        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];

          if (!reducedMotion && pointer.active) {
            const dx = p.x - pointer.x;
            const dy = p.y - pointer.y;
            const distSq = dx * dx + dy * dy;
            if (distSq < radiusSq && distSq > 0.01) {
              const dist = Math.sqrt(distSq);
              const force = (1 - dist / radius);
              const push = force * force * 14;
              const nx = dx / dist;
              const ny = dy / dist;
              // Radial push + subtle swirl & cursor drag
              p.vx += nx * push - ny * force * 3.2 + pointer.vx * force * 0.14;
              p.vy += ny * push + nx * force * 3.2 + pointer.vy * force * 0.14;
            }
          }

          if (!reducedMotion) {
            p.vx += (p.ox - p.x) * spring;
            p.vy += (p.oy - p.y) * spring;
            p.vx *= damping;
            p.vy *= damping;
            p.x += p.vx;
            p.y += p.vy;
          }

          const disp = Math.hypot(p.x - p.ox, p.y - p.oy);
          const glow = Math.min(1, disp / 26);

          if (glow > 0.08) {
            // Warm gold shimmer when displaced by cursor
            const rCol = Math.round(235 + 11 * glow);
            const gCol = Math.round(235 - 22 * glow);
            const bCol = Math.round(235 - 93 * glow);
            ctx.fillStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${(0.85 + 0.15 * glow).toFixed(2)})`;
          } else {
            ctx.fillStyle = "rgba(236, 240, 237, 0.82)";
          }

          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r * (1 + glow * 0.18), 0, Math.PI * 2);
          ctx.fill();
        }

        pointer.vx *= 0.7;
        pointer.vy *= 0.7;
      }

      requestAnimationFrame(animate);
    }

    // Build once fonts are ready so metrics match Inter 900
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        buildParticles();
        requestAnimationFrame(animate);
      });
    } else {
      buildParticles();
      requestAnimationFrame(animate);
    }
  }

  initBranding();
  initHero3D();
  initSnow();
  initBrandDots();
  initColorPalettes();
  bindEvents();
  loadCategories();
  loadProducts();
})();
