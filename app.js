(function () {
  const cfg = window.SHOP_CONFIG || {};
  const isWorkerConfigured = Boolean(cfg.TELEGRAM_WORKER_URL);

  // Flat editorial placeholder illustration (shown until real photos are uploaded)
  function makeSvgThumb(label, category) {
    const red = "#9e1f30";
    const brass = "#c9a45c";
    const fir = "#1c4031";

    function bauble(cx, cy, r, color) {
      return `
        <g transform="translate(${cx},${cy})">
          <rect x="${-r * 0.17}" y="${-r * 1.2}" width="${r * 0.34}" height="${r * 0.2}" rx="3" fill="${brass}"/>
          <circle cx="0" cy="${-r * 1.34}" r="${r * 0.1}" fill="none" stroke="${brass}" stroke-width="3"/>
          <circle r="${r}" fill="${color}"/>
          <ellipse rx="${r}" ry="${r * 0.32}" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="1.8"/>
          <ellipse rx="${r * 0.42}" ry="${r}" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="1.8"/>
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
      return `<g transform="translate(${cx},${cy})" stroke="${fir}" stroke-width="5" stroke-linecap="round" fill="none">${out}</g>`;
    }

    function star(cx, cy, outer, inner, fill) {
      const pts = [];
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const a = (i * 36 - 90) * Math.PI / 180;
        pts.push(`${(cx + Math.cos(a) * r).toFixed(1)},${(cy + Math.sin(a) * r).toFixed(1)}`);
      }
      return `<polygon points="${pts.join(" ")}" fill="${fill}" stroke="${brass}" stroke-width="3" stroke-linejoin="round"/>`;
    }

    function tree(cx, cy) {
      return `
        <g transform="translate(${cx},${cy})" stroke-linejoin="round">
          <rect x="-12" y="82" width="24" height="28" fill="#6b513e"/>
          <polygon points="0,-96 60,-18 -60,-18" fill="${fir}"/>
          <polygon points="0,-58 76,34 -76,34" fill="#25513f"/>
          <polygon points="0,-18 92,88 -92,88" fill="${fir}"/>
          <polygon points="0,-124 8,-104 28,-104 12,-92 18,-72 0,-84 -18,-72 -12,-92 -28,-104 -8,-104" fill="${brass}"/>
        </g>`;
    }

    let art;
    switch (category) {
      case "Подвески":
        art = snowflake(300, 210, 104);
        break;
      case "Фигурки":
        art = tree(300, 210);
        break;
      case "Наборы":
        art = bauble(196, 232, 58, red) + bauble(300, 200, 72, brass) + bauble(404, 236, 56, fir);
        break;
      case "Декор":
        art = star(300, 205, 112, 48, brass);
        break;
      default:
        art = bauble(300, 222, 92, red);
    }

    const safeLabel = String(label || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const labelSvg = safeLabel
      ? `<text x="300" y="416" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="14" fill="#776e63">${safeLabel}</text>`
      : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450" viewBox="0 0 600 450">
      <rect width="600" height="450" fill="#ede7db"/>
      ${art}
      ${labelSvg}
    </svg>`;
    return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
  }

  let allProducts = [];
  let activeCategory = "Все";
  let searchQuery = "";
  let sortMode = "default";
  let selectedProduct = null;
  let checkoutMode = "single"; // "single" | "cart"
  let cart = []; // [{ id, qty }]
  const CART_STORAGE_KEY = "kontur3d_cart_v1";
  const LEGACY_CART_STORAGE_KEY = "discad_cart_v1";
  let detailProduct = null;
  let detailGallery = [];
  let detailPhotoIdx = 0;
  let lastOrderSentAt = 0;
  let resetColorDropdown = () => {};
  let resetMaterialDropdown = () => {};
  let refreshOrderMaterialOptions = () => {};
  let resetDeliveryUI = () => {};
  let refreshOrderSummary = () => {};
  const pageLoadedAt = Date.now();

  function closeColorDropdowns(exceptWrap = null) {
    document.querySelectorAll("[data-color-dropdown], [data-mat-dropdown], [data-material-dropdown], [data-sort-dropdown], [data-city-autocomplete]").forEach((w) => {
      if (w === exceptWrap) return;
      const trig = w.querySelector(".color-select-trigger");
      const menu = w.querySelector(".color-select-menu");
      if (trig) trig.setAttribute("aria-expanded", "false");
      if (menu) menu.hidden = true;
    });
  }

  function revealDropdownMenu(menu) {
    if (!menu || !menu.closest(".modal-panel")) return;
    requestAnimationFrame(() => {
      menu.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  // =========================================================
  // INTERACTIVE FDM PRINT CYCLE ON HERO CANVAS
  // Snowflake -> Ornament -> Tree -> Gift (strict Z-ascending planar layers)
  // Rotate ONLY while holding left mouse button; short click switches model.
  // =========================================================
  function initHero3D() {
    const canvas = document.getElementById("hero3dCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let w = 560;
    let h = 340;
    let rotY = 0.52;
    let rotX = 0.44;
    let isDragging = false;
    let dragStart = { x: 0, y: 0, rotY: 0, rotX: 0, moved: false };
    let isVisible = true;

    const PRINT_DUR = 6.0;
    const HOLD_DUR = 1.4;
    const FADE_DUR = 0.45;
    const TOTAL_SLOT = PRINT_DUR + HOLD_DUR + FADE_DUR;

    let shapeIdx = 0;
    let slotTime = 0;
    let lastNow = performance.now();

    const lerp = (a, b, t) => a + (b - a) * t;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      w = Math.max(280, Math.round(rect.width || 560));
      h = Math.max(240, Math.round(rect.height || 340));
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function proj(x, y, z, cx, cy, scale, yaw, pitch) {
      const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
      const rx = x * cosY - y * sinY;
      const ry = x * sinY + y * cosY;
      const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
      const py = ry * cosP - z * sinP;
      const pz = ry * sinP + z * cosP;
      const persp = 500 / (500 + py);
      return { x: cx + rx * scale * persp, y: cy - pz * scale * persp };
    }

    function pushLayerPoly(segs, ptsXY, z, closed, lw = 2.0, role = "base") {
      const len = closed ? ptsXY.length : ptsXY.length - 1;
      for (let i = 0; i < len; i++) {
        const a = ptsXY[i], b = ptsXY[(i + 1) % ptsXY.length];
        segs.push({ x0: a[0], y0: a[1], z0: z, x1: b[0], y1: b[1], z1: z, lw, role });
      }
    }

    function pushLayerSeg(segs, x0, y0, x1, y1, z, lw = 2.0, role = "base") {
      segs.push({ x0, y0, z0: z, x1, y1, z1: z, lw, role });
    }

    function ringXY(r, n, rot = 0, radialFn = null) {
      const pts = [];
      for (let i = 0; i < n; i++) {
        const a = rot + (i / n) * Math.PI * 2;
        const rr = radialFn ? radialFn(a, r) : r;
        pts.push([Math.cos(a) * rr, Math.sin(a) * rr]);
      }
      return pts;
    }

    function sortByLayerZ(segs) {
      return segs
        .map((s, idx) => ({ s, idx, lz: Math.round(s.z0 * 10) }))
        .sort((a, b) => (a.lz - b.lz) || (a.idx - b.idx))
        .map((o) => o.s);
    }

    // 1. Snowflake — 4 planar layers strictly bottom-to-top
    function buildSnowflake() {
      const skirt = ringXY(104, 52).map(([x, y]) => [x, y, 0.4]);
      const segs = [];
      const layers = 4;
      for (let l = 0; l < layers; l++) {
        const z = 1.6 + l * 4.4;
        const role = l === 0 ? "gold" : "base";
        const lw = l === layers - 1 ? 2.8 : 2.1;
        pushLayerPoly(segs, ringXY(18, 6), z, true, lw, l === layers - 1 ? "gold" : role);
        pushLayerPoly(segs, ringXY(34, 6, Math.PI / 6), z, true, lw * 0.85, role);
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          const dx = Math.cos(a), dy = Math.sin(a);
          const px = -dy, py = dx;
          pushLayerSeg(segs, 0, 0, dx * 90, dy * 90, z, lw * 1.05, role);
          for (const [dist, bl] of [[30, 17], [55, 25], [74, 13]]) {
            const ex = dx * (dist + bl * 0.72), ey = dy * (dist + bl * 0.72);
            pushLayerSeg(segs, dx * dist, dy * dist, ex + px * bl * 0.72, ey + py * bl * 0.72, z, lw, role);
            pushLayerSeg(segs, dx * dist, dy * dist, ex - px * bl * 0.72, ey - py * bl * 0.72, z, lw, role);
          }
          pushLayerSeg(segs, dx * 90, dy * 90, dx * 97, dy * 97, z, lw * 0.9, "gold");
        }
      }
      return { skirt, segs: sortByLayerZ(segs), cyOff: 0.56, pitchBias: 0.34, bedHalf: 118 };
    }

    // 2. Ornament Ball — strictly horizontal Z slices including spiral relief & loop
    function buildOrnament() {
      const skirt = ringXY(74, 48).map(([x, y]) => [x, y, 0.4]);
      const segs = [];
      const R = 64, cz = 67;
      const numRings = 24;

      for (let i = 1; i <= numRings; i++) {
        const u = i / (numRings + 1);
        const z = cz - R * Math.cos(u * Math.PI);
        const baseR = Math.max(8, Math.sin(u * Math.PI) * R);
        const twist = u * 1.6;
        const isBand = Math.abs(u - 0.5) < 0.065;
        const role = isBand ? "accent" : (i % 6 === 0 ? "gold" : "base");
        const lw = isBand ? 2.5 : 1.8;

        const pts = ringXY(baseR, 36, twist, (a, rr) => rr + Math.cos(a * 8 - twist * 8) * (isBand ? 1.5 : 2.8));
        pushLayerPoly(segs, pts, z, true, lw, role);

        if (!isBand && i > 2 && i < numRings - 1 && i % 2 === 0) {
          for (let k = 0; k < 6; k++) {
            const a0 = (k / 6) * Math.PI * 2 + twist;
            const a1 = a0 + 0.14;
            pushLayerSeg(
              segs,
              Math.cos(a0) * (baseR + 2.6), Math.sin(a0) * (baseR + 2.6),
              Math.cos(a1) * (baseR + 2.6), Math.sin(a1) * (baseR + 2.6),
              z, 2.5, "gold"
            );
          }
        }
      }

      for (let i = 0; i < 4; i++) {
        const z = cz + R + 1.5 + i * 4.5;
        const r = 17 - i * 1.2;
        pushLayerPoly(segs, ringXY(r, 20, 0, (a, rr) => rr + Math.cos(a * 10) * 1.1), z, true, 2.2, "gold");
      }

      const loopCenterZ = cz + R + 28;
      const loopR = 11.5;
      const loopThick = 3.2;
      const loopSlices = 7;
      for (let i = 0; i <= loopSlices; i++) {
        const u = i / loopSlices;
        const z = loopCenterZ - loopR + u * (loopR * 2);
        const dz = z - loopCenterZ;
        const spanX = Math.sqrt(Math.max(0, loopR * loopR - dz * dz));
        if (i === 0 || i === loopSlices) {
          pushLayerSeg(segs, -Math.max(3.5, spanX), 0, Math.max(3.5, spanX), 0, z, 2.8, "gold");
        } else {
          pushLayerSeg(segs, -spanX, -loopThick * 0.5, -spanX, loopThick * 0.5, z, 2.8, "gold");
          pushLayerSeg(segs, spanX, -loopThick * 0.5, spanX, loopThick * 0.5, z, 2.8, "gold");
        }
      }

      return { skirt, segs: sortByLayerZ(segs), cyOff: 0.72, pitchBias: -0.05, bedHalf: 108 };
    }

    // 3. Layered Christmas Tree — single bottom-to-top Z pass
    function buildTree() {
      const skirt = ringXY(84, 48).map(([x, y]) => [x, y, 0.4]);
      const segs = [];

      for (let z = 2; z <= 16; z += 4.5) {
        pushLayerPoly(segs, ringXY(15, 14), z, true, 2.3, "gold");
      }

      const tiers = [
        { z0: 18, z1: 72, r0: 78, r1: 28 },
        { z0: 54, z1: 108, r0: 61, r1: 20 },
        { z0: 88, z1: 146, r0: 45, r1: 5 }
      ];
      const garlandZs = [42, 74, 108];

      for (let z = 18; z <= 146; z += 5.0) {
        const isGarland = garlandZs.some((gz) => Math.abs(z - gz) < 2.6);
        tiers.forEach((tier, tIdx) => {
          if (z >= tier.z0 && z <= tier.z1) {
            const u = (z - tier.z0) / (tier.z1 - tier.z0);
            const baseR = lerp(tier.r0, tier.r1, u);
            const isTierRim = z < tier.z0 + 4.8 && tIdx > 0;
            const role = isGarland ? "accent" : (isTierRim ? "gold" : "base");
            const pts = ringXY(baseR, 28, tIdx * 0.25 + u * 0.14, (a, rr) => rr * (0.78 + 0.22 * Math.cos(a * 6)));
            pushLayerPoly(segs, pts, z, true, isGarland ? 2.5 : 1.9, role);
          }
        });
      }

      const starBaseZ = 148;
      const starH = 26;
      const starSlices = 6;
      for (let i = 0; i <= starSlices; i++) {
        const u = i / starSlices;
        const z = starBaseZ + u * starH;
        let halfW;
        if (u < 0.36) halfW = lerp(11, 5.5, u / 0.36);
        else if (u < 0.6) halfW = lerp(5.5, 16, (u - 0.36) / 0.24);
        else halfW = lerp(16, 1.5, (u - 0.6) / 0.4);
        const depth = Math.max(1.2, (1 - Math.abs(u - 0.45)) * 4.2);
        const rect = [[-halfW, -depth * 0.5], [halfW, -depth * 0.5], [halfW, depth * 0.5], [-halfW, depth * 0.5]];
        pushLayerPoly(segs, rect, z, true, 2.3, "gold");
      }

      return { skirt, segs: sortByLayerZ(segs), cyOff: 0.77, pitchBias: -0.06, bedHalf: 110 };
    }

    // 4. Gift Box — strictly horizontal Z layers including ribbons and bow
    function buildGift() {
      const sk = 66;
      const skirt = [[-sk, -sk, 0.4], [sk, -sk, 0.4], [sk, sk, 0.4], [-sk, sk, 0.4]];
      const segs = [];

      const squareXY = (half) => [[-half, -half], [half, -half], [half, half], [-half, half]];
      const emitBoxLayer = (half, z, role, lw, rw) => {
        pushLayerPoly(segs, squareXY(half), z, true, lw, role);
        pushLayerSeg(segs, -rw, -half - 1.3, rw, -half - 1.3, z, 3.2, "accent");
        pushLayerSeg(segs, -rw, half + 1.3, rw, half + 1.3, z, 3.2, "accent");
        pushLayerSeg(segs, -half - 1.3, -rw, -half - 1.3, rw, z, 3.2, "accent");
        pushLayerSeg(segs, half + 1.3, -rw, half + 1.3, rw, z, 3.2, "accent");
      };

      const S = 48;
      for (let l = 0; l < 11; l++) emitBoxLayer(S, 2 + l * 6.5, "base", 2.0, 8.5);
      const L = 54;
      for (let l = 0; l < 4; l++) emitBoxLayer(L, 74 + l * 6, l === 3 ? "gold" : "base", 2.3, 9.5);

      const topZ = 96;
      for (let off = -6; off <= 6; off += 6) {
        pushLayerSeg(segs, -L, off, L, off, topZ, 2.6, "accent");
        pushLayerSeg(segs, off, -L, off, L, topZ, 2.6, "accent");
      }

      const bowH = 26;
      const bowSlices = 6;
      for (let s = 1; s <= bowSlices; s++) {
        const u = s / bowSlices;
        const z = topZ + u * bowH;
        if (u <= 0.6) pushLayerPoly(segs, ringXY(9.5 - u * 2.5, 10), z, true, 2.6, "accent");
        const arch = Math.sin(u * Math.PI);
        const reachOuter = 10 + arch * 26;
        const reachInner = Math.max(4, reachOuter - (6 + arch * 12));
        const lobeHalfW = 3.2 + arch * 4.4;

        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
          const dx = Math.cos(a), dy = Math.sin(a);
          const px = -dy, py = dx;
          if (u < 0.88) {
            const p0 = [dx * reachInner + px * lobeHalfW, dy * reachInner + py * lobeHalfW];
            const p1 = [dx * reachOuter + px * lobeHalfW * 0.85, dy * reachOuter + py * lobeHalfW * 0.85];
            const p2 = [dx * reachOuter - px * lobeHalfW * 0.85, dy * reachOuter - py * lobeHalfW * 0.85];
            const p3 = [dx * reachInner - px * lobeHalfW, dy * reachInner - py * lobeHalfW];
            pushLayerPoly(segs, [p0, p1, p2, p3], z, true, 2.5, "accent");
          } else {
            pushLayerSeg(segs, dx * reachInner, dy * reachInner, dx * reachOuter, dy * reachOuter, z, 2.8, "accent");
          }
        }
      }

      return { skirt, segs: sortByLayerZ(segs), cyOff: 0.72, pitchBias: 0.0, bedHalf: 108 };
    }

    const MODELS = [buildSnowflake(), buildOrnament(), buildTree(), buildGift()];

    function drawBedGrid(cx, cy, half, scale, yaw, pitch, alpha) {
      const step = half / 4;
      ctx.strokeStyle = `rgba(201, 164, 92, ${(0.15 * alpha).toFixed(3)})`;
      ctx.lineWidth = 1;
      for (let i = -half; i <= half + 0.1; i += step) {
        const a = proj(i, -half, 0, cx, cy, scale, yaw, pitch);
        const b = proj(i, half, 0, cx, cy, scale, yaw, pitch);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        const c = proj(-half, i, 0, cx, cy, scale, yaw, pitch);
        const d = proj(half, i, 0, cx, cy, scale, yaw, pitch);
        ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke();
      }
    }

    function drawNozzleHead(x, y, z, cx, cy, scale, yaw, pitch, alpha) {
      const tip = proj(x, y, z + 2, cx, cy, scale, yaw, pitch);
      const neck = proj(x, y, z + 16, cx, cy, scale, yaw, pitch);
      const top = proj(x, y, z + 36, cx, cy, scale, yaw, pitch);

      ctx.save();
      ctx.globalAlpha = alpha;
      const rL = proj(-106, y, z + 32, cx, cy, scale, yaw, pitch);
      const rR = proj(106, y, z + 32, cx, cy, scale, yaw, pitch);
      ctx.strokeStyle = "rgba(239, 234, 224, 0.14)";
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(rL.x, rL.y); ctx.lineTo(rR.x, rR.y); ctx.stroke();

      ctx.fillStyle = "#202924";
      ctx.strokeStyle = "#c9a45c";
      ctx.lineWidth = 1.15;
      ctx.fillRect(top.x - 10, neck.y - 14, 20, 14);
      ctx.strokeRect(top.x - 10, neck.y - 14, 20, 14);

      ctx.fillStyle = "#c9a45c";
      ctx.beginPath();
      ctx.moveTo(neck.x - 5.5, neck.y);
      ctx.lineTo(neck.x + 5.5, neck.y);
      ctx.lineTo(tip.x + 1.2, tip.y);
      ctx.lineTo(tip.x - 1.2, tip.y);
      ctx.closePath();
      ctx.fill();

      const g = ctx.createRadialGradient(tip.x, tip.y, 1, tip.x, tip.y, 14);
      g.addColorStop(0, "rgba(255, 232, 165, 0.96)");
      g.addColorStop(0.45, "rgba(201, 164, 92, 0.48)");
      g.addColorStop(1, "rgba(201, 164, 92, 0)");
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(tip.x, tip.y, 14, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    function strokeColor(role, heat, alpha) {
      if (heat > 0.72) return `rgba(255, 229, 168, ${alpha.toFixed(3)})`;
      if (heat > 0.25) return `rgba(201, 164, 92, ${(alpha * (0.68 + heat * 0.32)).toFixed(3)})`;
      if (role === "accent") return `rgba(184, 52, 66, ${(alpha * 0.94).toFixed(3)})`;
      if (role === "gold") return `rgba(201, 164, 92, ${(alpha * 0.86).toFixed(3)})`;
      return `rgba(239, 234, 224, ${(alpha * 0.84).toFixed(3)})`;
    }

    function drawFrame(now) {
      const dt = Math.min(0.05, (now - lastNow) * 0.001);
      lastNow = now;

      if (isVisible) {
        if (!reducedMotion) {
          slotTime += dt;
          if (slotTime >= TOTAL_SLOT) {
            slotTime = 0;
            shapeIdx = (shapeIdx + 1) % MODELS.length;
          }
        } else {
          slotTime = PRINT_DUR;
        }

        const model = MODELS[shapeIdx];
        const yaw = rotY;
        const pitch = clamp(rotX + model.pitchBias, 0.22, 1.15);
        const scale = Math.min(w / 520, h / 310, 1.12);
        const cx = w * 0.5;
        const cy = h * model.cyOff;

        const fadeIn = clamp(slotTime / 0.35, 0, 1);
        const fadeOut = slotTime > PRINT_DUR + HOLD_DUR
          ? clamp(1 - (slotTime - (PRINT_DUR + HOLD_DUR)) / FADE_DUR, 0, 1)
          : 1;
        const alpha = fadeIn * fadeOut;

        ctx.clearRect(0, 0, w, h);
        drawBedGrid(cx, cy, model.bedHalf, scale, yaw, pitch, fadeIn * 0.9 + 0.1);

        ctx.save();
        ctx.strokeStyle = `rgba(201, 164, 92, ${(0.34 * alpha).toFixed(3)})`;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        model.skirt.forEach((pt, i) => {
          const p = proj(pt[0], pt[1], pt[2], cx, cy, scale, yaw, pitch);
          if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        });
        ctx.closePath();
        ctx.stroke();
        ctx.restore();

        const prog = clamp(slotTime / PRINT_DUR, 0, 1);
        const exactCount = prog * model.segs.length;
        const fullCount = Math.floor(exactCount);
        const frac = exactCount - fullCount;

        let head = null;
        const cooldownSpan = Math.max(10, Math.floor(model.segs.length * 0.06));

        for (let i = 0; i < model.segs.length; i++) {
          const s = model.segs[i];
          if (i > fullCount) break;

          const isActive = i === fullCount && prog < 1;
          const age = fullCount - i;
          const heat = prog < 1 ? clamp(1 - age / cooldownSpan, 0, 1) : 0;

          const x1 = isActive ? lerp(s.x0, s.x1, frac) : s.x1;
          const y1 = isActive ? lerp(s.y0, s.y1, frac) : s.y1;
          const z1 = isActive ? lerp(s.z0, s.z1, frac) : s.z1;

          const p0 = proj(s.x0, s.y0, s.z0, cx, cy, scale, yaw, pitch);
          const p1 = proj(x1, y1, z1, cx, cy, scale, yaw, pitch);

          ctx.strokeStyle = strokeColor(s.role, isActive ? 1 : heat, alpha);
          ctx.lineWidth = isActive ? s.lw + 0.9 : s.lw;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();

          if (isActive) head = { x: x1, y: y1, z: z1 };
        }

        if (head && prog < 1) {
          drawNozzleHead(head.x, head.y, head.z, cx, cy, scale, yaw, pitch, alpha);
        } else if (prog >= 1 && !reducedMotion) {
          const last = model.segs[model.segs.length - 1];
          const liftT = clamp((slotTime - PRINT_DUR) / 0.5, 0, 1);
          drawNozzleHead(last.x1, last.y1, last.z1 + 12 + liftT * 36, cx, cy, scale, yaw, pitch, alpha * (1 - liftT));
        }
      }

      requestAnimationFrame(drawFrame);
    }

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      isDragging = true;
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = "grabbing";
      dragStart = { x: e.clientX, y: e.clientY, rotY, rotX, moved: false };
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!isDragging) return;
      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;
      if (Math.hypot(dx, dy) > 4) dragStart.moved = true;
      rotY = dragStart.rotY + dx * 0.011;
      rotX = clamp(dragStart.rotX + dy * 0.0085, 0.14, 1.05);
    });

    function endDrag(e) {
      if (!isDragging) return;
      isDragging = false;
      canvas.style.cursor = "grab";
      try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
      if (!dragStart.moved) {
        shapeIdx = (shapeIdx + 1) % MODELS.length;
        slotTime = 0;
      }
    }

    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);

    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((entries) => {
        isVisible = entries[0].isIntersecting;
      }, { threshold: 0.01 });
      io.observe(canvas);
    }

    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resize, 120);
    });

    resize();
    requestAnimationFrame(drawFrame);
  }

  // =========================================================
  // STOREFRONT HELPERS
  // =========================================================
  function initBranding() {
    if (cfg.SHOP_NAME) {
      document.title = `${cfg.SHOP_NAME} — студия 3D-печати на заказ`;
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
      footerTg.innerHTML = `Telegram: <a href="https://t.me/${encodeURIComponent(handle)}" target="_blank" rel="noopener">@${escapeHtml(handle)}</a>`;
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

  function formatPriceFrom(value) {
    return `от ${formatPrice(value)}`;
  }

  // Formula-based pricing via shared window.PRICING_CONFIG (from user's Google Sheet G19:G22)
  function getMaterialCatalogFlat() {
    const lib = window.MATERIALS_LIBRARY;
    const list = [];
    if (lib && Array.isArray(lib.sections)) {
      lib.sections.forEach((sec) => {
        (sec.items || []).forEach((it) => {
          list.push(it);
        });
      });
    }
    return list;
  }

  function findMaterialByCode(code) {
    if (!code) return null;
    const norm = String(code).trim().toLowerCase();
    return getMaterialCatalogFlat().find((it) => String(it.code || "").trim().toLowerCase() === norm) || null;
  }

  function getProductBasePrice(product) {
    const pCfg = window.PRICING_CONFIG;
    if (pCfg && typeof pCfg.getBaseUnitPrice === "function") {
      return pCfg.getBaseUnitPrice(product);
    }
    return Math.round(Number(product && product.price) || 0);
  }

  function getOrderMaterialCode() {
    return String(document.getElementById("orderMaterial")?.value || "").trim();
  }

  function calculateCheckoutPricing(items, materialCode) {
    const mat = findMaterialByCode(materialCode);
    const pCfg = window.PRICING_CONFIG;
    let baseTotal = 0;
    let itemsTotal = 0;
    let costTotal = 0;
    let profitTotal = 0;
    let extraTotal = 0;
    let totalWeightG = 0;
    let hasFormulaItem = false;

    const lines = items.map((it) => {
      const qty = Math.max(1, Number(it.quantity) || 1);
      totalWeightG += (Number(it.product.weight_g) || 0) * qty;

      if (pCfg && typeof pCfg.calculateItemPrice === "function") {
        const calc = pCfg.calculateItemPrice(it.product, mat ? mat.code : "PLA", qty);
        if (calc.mode === "formula") hasFormulaItem = true;
        baseTotal += calc.baseTotal;
        itemsTotal += calc.total;
        costTotal += calc.cost;
        profitTotal += calc.profit;
        extraTotal += calc.extraTotal;
        return {
          product: it.product,
          quantity: qty,
          mode: calc.mode,
          baseUnit: Math.round(calc.baseTotal / qty),
          surchargeUnit: Math.round(calc.diff / qty),
          unitPrice: calc.unitPrice,
          lineTotal: calc.total,
          diff: calc.diff,
          cost: calc.cost,
          profit: calc.profit,
          extraTotal: calc.extraTotal
        };
      }

      const baseUnit = Math.round(Number(it.product.price) || 0);
      const lineTotal = baseUnit * qty;
      baseTotal += lineTotal;
      itemsTotal += lineTotal;
      return {
        product: it.product,
        quantity: qty,
        mode: "fixed",
        baseUnit,
        surchargeUnit: 0,
        unitPrice: baseUnit,
        lineTotal,
        diff: 0,
        cost: 0,
        profit: 0,
        extraTotal: 0
      };
    });

    return {
      material: mat,
      isMaterialSelected: Boolean(mat),
      hasFormulaItem,
      baseTotal,
      surchargeTotal: itemsTotal - baseTotal,
      itemsTotal,
      costTotal,
      profitTotal,
      extraTotal,
      totalWeightG,
      lines
    };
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

  function formatProductWeight(p) {
    const g = Number(p && p.weight_g) || 0;
    if (g <= 0) return "";
    return g >= 1000
      ? `${(g / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} кг`
      : `${g} г`;
  }

  function loadCart() {
    try {
      const raw = localStorage.getItem(CART_STORAGE_KEY) || localStorage.getItem(LEGACY_CART_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      cart = Array.isArray(parsed)
        ? parsed
            .filter((x) => x && x.id)
            .map((x) => ({ id: String(x.id), qty: Math.max(1, Math.min(100, Number(x.qty) || 1)) }))
        : [];
    } catch (_) {
      cart = [];
    }
  }

  function saveCart() {
    try {
      localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch (_) {}
  }

  function getResolvedCartItems() {
    return cart
      .map((entry) => {
        const product = allProducts.find((p) => String(p.id) === String(entry.id));
        return product ? { id: entry.id, quantity: entry.qty, product } : null;
      })
      .filter(Boolean);
  }

  function getCheckoutItems() {
    if (checkoutMode === "cart") {
      return getResolvedCartItems();
    }
    if (selectedProduct) {
      const qtyInput = document.getElementById("orderQty");
      const qty = Math.max(1, Math.min(100, Number(qtyInput?.value) || 1));
      return [{ id: String(selectedProduct.id), quantity: qty, product: selectedProduct }];
    }
    return [];
  }

  function updateCartUI() {
    const resolved = getResolvedCartItems();
    const totalCount = resolved.reduce((acc, it) => acc + it.quantity, 0);
    const subtotal = resolved.reduce((acc, it) => acc + getProductBasePrice(it.product) * it.quantity, 0);
    const cur = cfg.CURRENCY || "₽";

    const badge = document.getElementById("cartBadge");
    if (badge) {
      badge.textContent = totalCount;
      badge.hidden = totalCount === 0;
    }

    const subtitle = document.getElementById("cartSubtitle");
    if (subtitle) {
      subtitle.textContent = totalCount === 0 ? "Пока пусто" : `${totalCount} шт. в корзине`;
    }

    const itemsWrap = document.getElementById("cartItems");
    const footer = document.getElementById("cartFooter");
    if (!itemsWrap || !footer) return;

    if (!resolved.length) {
      itemsWrap.innerHTML = `<div class="cart-empty">В корзине пока пусто.<br>Добавьте понравившиеся модели из каталога.</div>`;
      footer.hidden = true;
      return;
    }

    itemsWrap.innerHTML = resolved
      .map((entry) => {
        const p = entry.product;
        const img = getProductPhotos(p)[0];
        const w = formatProductWeight(p);
        const linePrice = getProductBasePrice(p) * entry.quantity;
        return `
          <div class="cart-item" data-cart-id="${escapeHtml(p.id)}">
            <img src="${escapeHtml(img)}" alt="${escapeHtml(p.title)}" class="cart-item-img" />
            <div class="cart-item-body">
              <div class="cart-item-top">
                <div>
                  <div class="cart-item-title">${escapeHtml(p.title)}</div>
                  <div class="cart-item-meta">${escapeHtml([formatDimensions(p), w].filter(Boolean).join(" · "))}</div>
                </div>
                <button type="button" class="cart-item-remove" data-cart-rm="${escapeHtml(p.id)}" aria-label="Удалить из корзины">&times;</button>
              </div>
              <div class="cart-item-bottom">
                <div class="qty-stepper" aria-label="Количество">
                  <button type="button" data-cart-dec="${escapeHtml(p.id)}" aria-label="Уменьшить">−</button>
                  <span>${entry.quantity}</span>
                  <button type="button" data-cart-inc="${escapeHtml(p.id)}" aria-label="Увеличить">+</button>
                </div>
                <div class="cart-item-price">${linePrice.toLocaleString("ru-RU")} ${escapeHtml(cur)}</div>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    const subtotalEl = document.getElementById("cartSubtotal");
    if (subtotalEl) {
      subtotalEl.textContent = `${subtotal.toLocaleString("ru-RU")} ${cur}`;
    }
    footer.hidden = false;
  }

  function addToCart(product, triggerBtn = null) {
    if (!product) return;
    const id = String(product.id);
    const existing = cart.find((x) => x.id === id);
    if (existing) {
      existing.qty = Math.min(100, existing.qty + 1);
    } else {
      cart.push({ id, qty: 1 });
    }
    saveCart();
    updateCartUI();
    window.K3D_METRIKA?.addToCart(product, getProductBasePrice(product));

    if (triggerBtn) {
      const prev = triggerBtn.textContent;
      triggerBtn.textContent = "Добавлено";
      triggerBtn.disabled = true;
      setTimeout(() => {
        triggerBtn.textContent = prev;
        triggerBtn.disabled = false;
      }, 950);
    }
  }

  function openCartDrawer() {
    const drawer = document.getElementById("cartDrawer");
    const toggle = document.getElementById("cartToggleBtn");
    if (!drawer) return;
    updateCartUI();
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    toggle?.setAttribute("aria-expanded", "true");
    window.K3D_METRIKA?.openCart();
  }

  function closeCartDrawer() {
    const drawer = document.getElementById("cartDrawer");
    const toggle = document.getElementById("cartToggleBtn");
    if (!drawer) return;
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
    toggle?.setAttribute("aria-expanded", "false");
  }

  function getProductCategories(p) {
    if (!p) return [];
    const arr = Array.isArray(p.categories) ? p.categories : [];
    const cleaned = arr.map((c) => String(c || "").trim()).filter(Boolean);
    if (cleaned.length) return Array.from(new Set(cleaned));
    const single = String(p.category || "").trim();
    return single ? [single] : [];
  }

  function formatProductCategories(p, fallback = "") {
    const cats = getProductCategories(p);
    return cats.length ? cats.join(", ") : fallback;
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
      list.push(makeSvgThumb("", p.category));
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
      updateCartUI();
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
      const pCats = getProductCategories(p);
      const effCats = pCats.length ? pCats : ["Декор"];
      const matchCat = activeCategory === "Все" || effCats.includes(activeCategory);
      const hay = `${p.title} ${p.description} ${effCats.join(" ")} ${formatDimensions(p)}`.toLowerCase();
      const matchQuery = !q || hay.includes(q);
      return matchCat && matchQuery;
    });

    if (sortMode === "price_asc") {
      filtered.sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));
    } else if (sortMode === "price_desc") {
      filtered.sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
    }

    if (countEl) {
      countEl.textContent = `Показано ${filtered.length}`;
    }

    if (!filtered.length) {
      grid.innerHTML = `<div class="empty-state">По выбранным параметрам товаров нет. Попробуйте другую категорию или опишите идею в форме заказа ниже.</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((p) => {
        const photos = getProductPhotos(p);
        const imgSrc = photos[0];
        const photoCountTag = photos.length > 1
          ? `<div class="product-badges"><span class="tag tag-photo-count">${photos.length} фото</span></div>`
          : "";
        const dims = formatDimensions(p);
        const weightTxt = formatProductWeight(p);
        const catsLabel = formatProductCategories(p);
        const metaParts = [catsLabel, dims, weightTxt].filter(Boolean).join(" · ");

        return `
          <article class="product-card" data-open-id="${escapeHtml(p.id)}">
            <div class="product-media">
              <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(p.title)}" loading="lazy" />
              ${photoCountTag}
            </div>
            <div class="product-body">
              <div class="product-meta">${escapeHtml(metaParts)}</div>
              <h3 class="product-title">${escapeHtml(p.title)}</h3>
              <p class="product-desc">${escapeHtml(p.description || "")}</p>
              <div class="product-footer">
                <div class="product-price">${formatPriceFrom(getProductBasePrice(p))}</div>
                <div class="product-card-actions">
                  <button type="button" class="btn-card-link" data-open-id="${escapeHtml(p.id)}">
                    Подробнее
                  </button>
                  <button type="button" class="btn btn-primary btn-xs" data-add-cart-id="${escapeHtml(p.id)}">
                    В корзину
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
  // PRODUCT DETAIL MODAL, PHOTO GALLERY & ZOOM LIGHTBOX
  // =========================================================
  let lightboxScale = 1;
  let lightboxTx = 0;
  let lightboxTy = 0;
  let lightboxDragStart = null;
  let lightboxDidDrag = false;
  let shareResetTimer = null;

  const ZOOM_IN_SVG = `
    <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
      <line x1="11" y1="8" x2="11" y2="14" />
      <line x1="8" y1="11" x2="14" y2="11" />
    </svg>`;
  const ZOOM_OUT_SVG = `
    <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
      <line x1="8" y1="11" x2="14" y2="11" />
    </svg>`;

  function isLightboxOpen() {
    const lb = document.getElementById("photoLightbox");
    return Boolean(lb && lb.classList.contains("open"));
  }

  function clampLightboxPan() {
    const stage = document.getElementById("lightboxStage");
    const img = document.getElementById("lightboxImg");
    if (!stage || !img || lightboxScale <= 1) {
      lightboxTx = 0;
      lightboxTy = 0;
      return;
    }
    const maxX = Math.max(0, (img.clientWidth * lightboxScale - stage.clientWidth) * 0.5 + 48);
    const maxY = Math.max(0, (img.clientHeight * lightboxScale - stage.clientHeight) * 0.5 + 48);
    lightboxTx = Math.max(-maxX, Math.min(maxX, lightboxTx));
    lightboxTy = Math.max(-maxY, Math.min(maxY, lightboxTy));
  }

  function applyLightboxTransform() {
    const img = document.getElementById("lightboxImg");
    const zoomBtn = document.getElementById("lightboxZoomBtn");
    if (!img) return;
    clampLightboxPan();
    img.style.transform = `translate3d(${lightboxTx}px, ${lightboxTy}px, 0) scale(${lightboxScale})`;
    const zoomed = lightboxScale > 1.01;
    img.classList.toggle("is-zoomed", zoomed);
    if (zoomBtn) {
      zoomBtn.innerHTML = zoomed ? ZOOM_OUT_SVG : ZOOM_IN_SVG;
      zoomBtn.setAttribute("aria-label", zoomed ? "Уменьшить фото" : "Увеличить фото");
    }
  }

  function setLightboxZoom(nextScale) {
    lightboxScale = Math.max(1, Math.min(3, nextScale));
    if (lightboxScale <= 1.01) {
      lightboxScale = 1;
      lightboxTx = 0;
      lightboxTy = 0;
    }
    applyLightboxTransform();
  }

  function renderLightboxPhoto() {
    const img = document.getElementById("lightboxImg");
    const counter = document.getElementById("lightboxCounter");
    const prevBtn = document.getElementById("lightboxPrev");
    const nextBtn = document.getElementById("lightboxNext");
    if (!img || !detailGallery.length) return;

    img.src = detailGallery[detailPhotoIdx];
    img.alt = detailProduct ? `${detailProduct.title} — фото ${detailPhotoIdx + 1}` : `Фото ${detailPhotoIdx + 1}`;
    const hasMultiple = detailGallery.length > 1;
    if (prevBtn) prevBtn.style.display = hasMultiple ? "flex" : "none";
    if (nextBtn) nextBtn.style.display = hasMultiple ? "flex" : "none";
    if (counter) {
      counter.textContent = `${detailPhotoIdx + 1} / ${detailGallery.length}`;
      counter.style.display = hasMultiple ? "inline-flex" : "none";
    }
    setLightboxZoom(1);
  }

  function openLightbox() {
    if (!detailGallery.length) return;
    const lb = document.getElementById("photoLightbox");
    if (!lb) return;
    renderLightboxPhoto();
    lb.classList.add("open");
    lb.setAttribute("aria-hidden", "false");
  }

  function closeLightbox() {
    const lb = document.getElementById("photoLightbox");
    if (!lb || !lb.classList.contains("open")) return;
    lb.classList.remove("open");
    lb.setAttribute("aria-hidden", "true");
    setLightboxZoom(1);
  }

  function stepGallery(delta) {
    if (detailGallery.length <= 1) return;
    detailPhotoIdx = (detailPhotoIdx + delta + detailGallery.length) % detailGallery.length;
    renderDetailPhoto();
    if (isLightboxOpen()) renderLightboxPhoto();
  }

  function renderDetailPhoto() {
    const mainImg = document.getElementById("detailMainImg");
    const thumbsWrap = document.getElementById("detailThumbs");
    const prevBtn = document.getElementById("galleryPrev");
    const nextBtn = document.getElementById("galleryNext");
    const counter = document.getElementById("galleryCounter");
    const zoomBtn = document.getElementById("galleryZoomBtn");

    if (!detailGallery.length || !mainImg) return;
    mainImg.src = detailGallery[detailPhotoIdx];
    mainImg.alt = detailProduct ? detailProduct.title : "";

    const hasMultiple = detailGallery.length > 1;
    if (prevBtn) prevBtn.style.display = hasMultiple ? "flex" : "none";
    if (nextBtn) nextBtn.style.display = hasMultiple ? "flex" : "none";
    if (zoomBtn) zoomBtn.style.display = "flex";
    if (counter) {
      counter.hidden = !hasMultiple;
      counter.textContent = `${detailPhotoIdx + 1} / ${detailGallery.length}`;
    }

    if (thumbsWrap) {
      if (hasMultiple) {
        thumbsWrap.innerHTML = detailGallery
          .map((url, idx) => `
            <button type="button" class="detail-thumb-btn ${idx === detailPhotoIdx ? "active" : ""}" data-thumb-idx="${idx}" aria-label="Показать фото ${idx + 1}">
              <img src="${escapeHtml(url)}" alt="Фото ${idx + 1}" />
            </button>
          `)
          .join("");
      } else {
        thumbsWrap.innerHTML = "";
      }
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

    const resetFns = new Map();

    document.querySelectorAll("[data-color-dropdown]").forEach((wrap) => {
      const targetId = wrap.dataset.colorDropdown;
      const hiddenInput = document.getElementById(targetId);
      const otherInput = document.getElementById(`${targetId}Other`);
      const trigger = wrap.querySelector(".color-select-trigger");
      const menu = wrap.querySelector(".color-select-menu");
      const dotEl = trigger?.querySelector(".color-swatch-dot");
      const labelEl = trigger?.querySelector(".color-select-label");
      if (!trigger || !menu || !dotEl || !labelEl) return;

      menu.innerHTML = colors
        .map((c) => `
          <button type="button" class="color-select-option" role="option" aria-selected="false" data-color-name="${escapeHtml(c.name)}" data-color-hex="${escapeHtml(c.hex)}">
            <span class="color-swatch-dot" style="background:${escapeHtml(c.hex)}" aria-hidden="true"></span>
            <span>${escapeHtml(c.name)}</span>
          </button>
        `)
        .join("") + `
          <button type="button" class="color-select-option color-select-option-other" role="option" aria-selected="false" data-color-other="true">
            <span class="color-swatch-dot color-dot-empty" aria-hidden="true"></span>
            <span>Другой цвет</span>
          </button>
        `;

      function setPlaceholder() {
        if (hiddenInput) hiddenInput.value = "";
        if (otherInput) {
          otherInput.value = "";
          otherInput.style.display = "none";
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

      resetFns.set(targetId, setPlaceholder);

      trigger.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = trigger.getAttribute("aria-expanded") === "true";
        closeColorDropdowns(wrap);
        trigger.setAttribute("aria-expanded", isOpen ? "false" : "true");
        menu.hidden = isOpen;
        if (!isOpen) revealDropdownMenu(menu);
      });

      menu.addEventListener("click", (e) => {
        const opt = e.target.closest(".color-select-option");
        if (!opt) return;

        menu.querySelectorAll(".color-select-option").forEach((o) => {
          o.classList.remove("active");
          o.setAttribute("aria-selected", "false");
        });
        opt.classList.add("active");
        opt.setAttribute("aria-selected", "true");

        if (opt.dataset.colorOther === "true") {
          dotEl.className = "color-swatch-dot color-dot-empty";
          dotEl.style.background = "";
          labelEl.textContent = "Другой цвет";
          labelEl.classList.remove("is-placeholder");
          if (otherInput) {
            otherInput.style.display = "";
            if (hiddenInput) hiddenInput.value = otherInput.value.trim();
            otherInput.focus();
          }
        } else {
          const name = opt.dataset.colorName || "";
          const hex = opt.dataset.colorHex || "";
          if (hiddenInput) hiddenInput.value = name;
          if (otherInput) {
            otherInput.value = "";
            otherInput.style.display = "none";
          }
          dotEl.className = "color-swatch-dot";
          dotEl.style.background = hex;
          labelEl.textContent = name;
          labelEl.classList.remove("is-placeholder");
        }

        trigger.setAttribute("aria-expanded", "false");
        menu.hidden = true;
      });

      otherInput?.addEventListener("input", () => {
        if (hiddenInput) hiddenInput.value = otherInput.value.trim();
      });
    });

    resetColorDropdown = (id) => {
      const fn = resetFns.get(id);
      if (fn) fn();
    };
  }

  function openDetailModal(product) {
    detailProduct = product;
    detailGallery = getProductPhotos(product);
    detailPhotoIdx = 0;
    window.K3D_METRIKA?.viewProduct(product, getProductBasePrice(product));

    const pCats = getProductCategories(product);
    document.getElementById("detailBadges").innerHTML = (pCats.length ? pCats : ["Декор"])
      .map((c) => `<span class="tag">${escapeHtml(c)}</span>`)
      .join("");
    document.getElementById("detailTitle").textContent = product.title || "";
    document.getElementById("detailPrice").textContent = formatPriceFrom(getProductBasePrice(product));
    document.getElementById("detailDesc").textContent = product.description || "Описание не указано.";
    document.getElementById("detailDims").textContent = formatDimensions(product) || "По запросу";
    const weightEl = document.getElementById("detailWeight");
    if (weightEl) weightEl.textContent = formatProductWeight(product) || "По запросу";
    document.getElementById("detailCategory").textContent = pCats.length ? pCats.join(", ") : "—";

    const shareBtn = document.getElementById("detailShareBtn");
    const shareLabel = document.getElementById("detailShareLabel");
    if (shareBtn) shareBtn.classList.remove("is-copied");
    if (shareLabel) shareLabel.textContent = "Поделиться";
    if (shareResetTimer) {
      clearTimeout(shareResetTimer);
      shareResetTimer = null;
    }

    renderDetailPhoto();
    setItemUrlParam(product.id);

    const modal = document.getElementById("detailModal");
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeDetailModal() {
    closeLightbox();
    const modal = document.getElementById("detailModal");
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
    setItemUrlParam(null);
  }

  // =========================================================
  // ORDER MODAL (single-item mode OR full cart mode)
  // =========================================================
  function renderModalProductSummary() {
    const summary = document.getElementById("modalProductSummary");
    if (!summary) return;
    const matCode = getOrderMaterialCode();
    const cur = cfg.CURRENCY || "₽";

    if (checkoutMode === "cart") {
      const items = getResolvedCartItems();
      if (!items.length) return;
      const pricing = calculateCheckoutPricing(items, matCode);
      summary.innerHTML = `
        <div class="modal-cart-list">
          ${pricing.lines.map((ln) => `
            <div class="modal-cart-row">
              <span>${escapeHtml(ln.product.title)} × ${ln.quantity}</span>
              <span>${ln.lineTotal.toLocaleString("ru-RU")} ${escapeHtml(cur)}</span>
            </div>
          `).join("")}
        </div>
      `;
    } else {
      if (!selectedProduct) return;
      const imgSrc = getProductPhotos(selectedProduct)[0];
      const dims = formatDimensions(selectedProduct);
      const weightTxt = formatProductWeight(selectedProduct);
      const singlePricing = calculateCheckoutPricing([{ product: selectedProduct, quantity: 1 }], matCode);
      const unitPrice = singlePricing.itemsTotal;
      const priceText = singlePricing.isMaterialSelected ? formatPrice(unitPrice) : formatPriceFrom(unitPrice);
      summary.innerHTML = `
        <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(selectedProduct.title)}" />
        <div>
          <div style="font-weight: 600; font-size: 15px;">${escapeHtml(selectedProduct.title)}</div>
          <div style="font-size: 13px; color: var(--paper-text-muted);" class="tabular">
            ${escapeHtml([dims, weightTxt].filter(Boolean).join(" · "))}${dims || weightTxt ? " · " : ""}<strong>${escapeHtml(priceText)}</strong>
          </div>
        </div>
      `;
    }
  }

  function openOrderModal(product, mode = "single") {
    checkoutMode = mode === "cart" ? "cart" : "single";
    selectedProduct = checkoutMode === "single" ? product : null;
    const modal = document.getElementById("orderModal");
    const matQtyRow = document.getElementById("orderMatQtyRow");
    const qtyField = document.getElementById("orderQtyField");
    const alertEl = document.getElementById("productOrderAlert");
    const form = document.getElementById("productOrderForm");

    if (form) form.reset();
    resetColorDropdown("orderColor");
    resetMaterialDropdown("orderMaterial");
    resetDeliveryUI();
    if (alertEl) {
      alertEl.className = "alert";
      alertEl.textContent = "";
    }

    if (checkoutMode === "cart") {
      if (!getResolvedCartItems().length) return;
      if (qtyField) qtyField.style.display = "none";
      if (matQtyRow) matQtyRow.classList.add("is-cart-mode");
    } else {
      if (!selectedProduct) return;
      if (qtyField) qtyField.style.display = "";
      if (matQtyRow) matQtyRow.classList.remove("is-cart-mode");
    }

    refreshOrderMaterialOptions();
    renderModalProductSummary();
    refreshOrderSummary();
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
  }

  function closeOrderModal() {
    closeColorDropdowns();
    const modal = document.getElementById("orderModal");
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
    selectedProduct = null;
    checkoutMode = "single";
  }

  function openOrderSuccessModal() {
    const modal = document.getElementById("orderSuccessModal");
    if (!modal) return;
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
    document.getElementById("orderSuccessOkBtn")?.focus();
  }

  function closeOrderSuccessModal() {
    const modal = document.getElementById("orderSuccessModal");
    if (!modal) return;
    modal.classList.remove("open");
    modal.setAttribute("aria-hidden", "true");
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

    const sortWrap = document.querySelector("[data-sort-dropdown]");
    if (sortWrap) {
      const sortTrig = sortWrap.querySelector(".color-select-trigger");
      const sortMenu = sortWrap.querySelector(".color-select-menu");
      const sortLabel = sortTrig?.querySelector(".color-select-label");
      sortTrig?.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = sortTrig.getAttribute("aria-expanded") === "true";
        closeColorDropdowns(sortWrap);
        sortTrig.setAttribute("aria-expanded", isOpen ? "false" : "true");
        if (sortMenu) sortMenu.hidden = isOpen;
      });
      sortMenu?.addEventListener("click", (e) => {
        const opt = e.target.closest("[data-sort-val]");
        if (!opt) return;
        sortMode = opt.dataset.sortVal || "default";
        sortMenu.querySelectorAll(".color-select-option").forEach((o) => {
          const active = o === opt;
          o.classList.toggle("active", active);
          o.setAttribute("aria-selected", active ? "true" : "false");
        });
        if (sortLabel) sortLabel.textContent = opt.textContent.trim();
        sortTrig?.setAttribute("aria-expanded", "false");
        sortMenu.hidden = true;
        renderProducts();
      });
    }

    // Product Grid clicks: Add to cart / Order vs Card / Details
    const grid = document.getElementById("productGrid");
    if (grid) {
      grid.addEventListener("click", (e) => {
        const addBtn = e.target.closest("[data-add-cart-id]");
        if (addBtn) {
          e.stopPropagation();
          const product = allProducts.find((p) => String(p.id) === String(addBtn.dataset.addCartId));
          if (product) addToCart(product, addBtn);
          return;
        }
        const orderBtn = e.target.closest("[data-order-id]");
        if (orderBtn) {
          e.stopPropagation();
          const product = allProducts.find((p) => String(p.id) === String(orderBtn.dataset.orderId));
          if (product) openOrderModal(product, "single");
          return;
        }
        const card = e.target.closest("[data-open-id]");
        if (card) {
          const product = allProducts.find((p) => String(p.id) === String(card.dataset.openId));
          if (product) openDetailModal(product);
        }
      });
    }

    // Cart Drawer controls
    document.getElementById("cartToggleBtn")?.addEventListener("click", openCartDrawer);
    document.getElementById("closeCartDrawer")?.addEventListener("click", closeCartDrawer);
    document.getElementById("cartDrawer")?.addEventListener("click", (e) => {
      if (e.target.id === "cartDrawer") closeCartDrawer();
    });
    document.getElementById("cartItems")?.addEventListener("click", (e) => {
      const rmBtn = e.target.closest("[data-cart-rm]");
      if (rmBtn) {
        cart = cart.filter((x) => x.id !== String(rmBtn.dataset.cartRm));
        saveCart();
        updateCartUI();
        return;
      }
      const incBtn = e.target.closest("[data-cart-inc]");
      if (incBtn) {
        const entry = cart.find((x) => x.id === String(incBtn.dataset.cartInc));
        if (entry) {
          entry.qty = Math.min(100, entry.qty + 1);
          saveCart();
          updateCartUI();
        }
        return;
      }
      const decBtn = e.target.closest("[data-cart-dec]");
      if (decBtn) {
        const id = String(decBtn.dataset.cartDec);
        const entry = cart.find((x) => x.id === id);
        if (entry) {
          if (entry.qty > 1) entry.qty -= 1;
          else cart = cart.filter((x) => x.id !== id);
          saveCart();
          updateCartUI();
        }
      }
    });
    document.getElementById("cartClearBtn")?.addEventListener("click", () => {
      cart = [];
      saveCart();
      updateCartUI();
    });
    document.getElementById("cartCheckoutBtn")?.addEventListener("click", () => {
      if (!getResolvedCartItems().length) return;
      closeCartDrawer();
      openOrderModal(null, "cart");
    });

    // Detail Modal controls
    const closeDetailBtn = document.getElementById("closeDetailModal");
    const detailModal = document.getElementById("detailModal");
    if (closeDetailBtn) closeDetailBtn.addEventListener("click", closeDetailModal);
    if (detailModal) {
      detailModal.addEventListener("click", (e) => {
        if (e.target === detailModal) closeDetailModal();
      });
    }

    document.getElementById("galleryPrev")?.addEventListener("click", () => stepGallery(-1));
    document.getElementById("galleryNext")?.addEventListener("click", () => stepGallery(1));
    document.getElementById("galleryZoomBtn")?.addEventListener("click", openLightbox);
    document.getElementById("detailMainImg")?.addEventListener("click", () => {
      if (detailGallery.length) openLightbox();
    });

    // Touch swipe on detail gallery photo
    const photoWrap = document.getElementById("detailPhotoWrap");
    if (photoWrap) {
      let swipeStartX = 0;
      let swipeStartY = 0;
      photoWrap.addEventListener("touchstart", (e) => {
        if (e.touches.length !== 1) return;
        swipeStartX = e.touches[0].clientX;
        swipeStartY = e.touches[0].clientY;
      }, { passive: true });
      photoWrap.addEventListener("touchend", (e) => {
        if (detailGallery.length <= 1 || !e.changedTouches.length) return;
        const dx = e.changedTouches[0].clientX - swipeStartX;
        const dy = e.changedTouches[0].clientY - swipeStartY;
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
          stepGallery(dx < 0 ? 1 : -1);
        }
      }, { passive: true });
    }

    // Lightbox controls (zoom, pan, swipe, nav)
    const lightbox = document.getElementById("photoLightbox");
    const lightboxStage = document.getElementById("lightboxStage");
    const lightboxImg = document.getElementById("lightboxImg");

    document.getElementById("closeLightbox")?.addEventListener("click", closeLightbox);
    document.getElementById("lightboxPrev")?.addEventListener("click", () => stepGallery(-1));
    document.getElementById("lightboxNext")?.addEventListener("click", () => stepGallery(1));
    document.getElementById("lightboxZoomBtn")?.addEventListener("click", () => {
      setLightboxZoom(lightboxScale > 1.01 ? 1 : 2);
    });

    lightbox?.addEventListener("click", (e) => {
      if (e.target === lightbox || e.target === lightboxStage) {
        closeLightbox();
      }
    });

    lightboxImg?.addEventListener("click", () => {
      if (lightboxDidDrag) {
        lightboxDidDrag = false;
        return;
      }
      setLightboxZoom(lightboxScale > 1.01 ? 1 : 2);
    });

    lightboxStage?.addEventListener("wheel", (e) => {
      if (!isLightboxOpen()) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.35 : -0.35;
      setLightboxZoom(lightboxScale + delta);
    }, { passive: false });

    lightboxImg?.addEventListener("pointerdown", (e) => {
      if (lightboxScale <= 1.01) return;
      lightboxDragStart = { x: e.clientX - lightboxTx, y: e.clientY - lightboxTy, rawX: e.clientX, rawY: e.clientY };
      lightboxDidDrag = false;
      lightboxImg.classList.add("is-dragging");
      try { lightboxImg.setPointerCapture(e.pointerId); } catch (_) {}
    });

    lightboxImg?.addEventListener("pointermove", (e) => {
      if (!lightboxDragStart) return;
      const moveDist = Math.hypot(e.clientX - lightboxDragStart.rawX, e.clientY - lightboxDragStart.rawY);
      if (moveDist > 5) lightboxDidDrag = true;
      lightboxTx = e.clientX - lightboxDragStart.x;
      lightboxTy = e.clientY - lightboxDragStart.y;
      applyLightboxTransform();
    });

    const endLightboxDrag = () => {
      if (!lightboxDragStart) return;
      lightboxDragStart = null;
      lightboxImg?.classList.remove("is-dragging");
    };
    lightboxImg?.addEventListener("pointerup", endLightboxDrag);
    lightboxImg?.addEventListener("pointercancel", endLightboxDrag);

    // Touch swipe in lightbox when not zoomed
    if (lightboxStage) {
      let lbSwipeX = 0;
      let lbSwipeY = 0;
      lightboxStage.addEventListener("touchstart", (e) => {
        if (lightboxScale > 1.01 || e.touches.length !== 1) return;
        lbSwipeX = e.touches[0].clientX;
        lbSwipeY = e.touches[0].clientY;
      }, { passive: true });
      lightboxStage.addEventListener("touchend", (e) => {
        if (lightboxScale > 1.01 || detailGallery.length <= 1 || !e.changedTouches.length) return;
        const dx = e.changedTouches[0].clientX - lbSwipeX;
        const dy = e.changedTouches[0].clientY - lbSwipeY;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
          stepGallery(dx < 0 ? 1 : -1);
        }
      }, { passive: true });
    }

    document.getElementById("detailThumbs")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-thumb-idx]");
      if (!btn) return;
      detailPhotoIdx = Number(btn.dataset.thumbIdx) || 0;
      renderDetailPhoto();
    });

    document.getElementById("detailAddCartBtn")?.addEventListener("click", (e) => {
      if (detailProduct) addToCart(detailProduct, e.currentTarget);
    });

    document.getElementById("detailOrderBtn")?.addEventListener("click", () => {
      const p = detailProduct;
      closeDetailModal();
      if (p) openOrderModal(p, "single");
    });

    document.getElementById("detailShareBtn")?.addEventListener("click", async () => {
      if (!detailProduct) return;
      const shareBtn = document.getElementById("detailShareBtn");
      const shareLabel = document.getElementById("detailShareLabel");
      const url = new URL(window.location.href);
      url.searchParams.set("item", detailProduct.id);
      const link = url.toString();
      try {
        await navigator.clipboard.writeText(link);
        if (shareLabel) shareLabel.textContent = "Скопировано";
        shareBtn?.classList.add("is-copied");
      } catch (_) {
        window.prompt("Скопируйте ссылку на товар:", link);
      }
      if (shareResetTimer) clearTimeout(shareResetTimer);
      shareResetTimer = setTimeout(() => {
        if (shareLabel) shareLabel.textContent = "Поделиться";
        shareBtn?.classList.remove("is-copied");
        shareResetTimer = null;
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
    // Order Success Modal controls
    const successModal = document.getElementById("orderSuccessModal");
    document.getElementById("closeOrderSuccessModal")?.addEventListener("click", closeOrderSuccessModal);
    document.getElementById("orderSuccessOkBtn")?.addEventListener("click", closeOrderSuccessModal);
    successModal?.addEventListener("click", (e) => {
      if (e.target === successModal) closeOrderSuccessModal();
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("[data-color-dropdown], [data-mat-dropdown], [data-material-dropdown], [data-sort-dropdown], [data-city-autocomplete]")) {
        closeColorDropdowns();
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (isLightboxOpen()) {
          closeLightbox();
          return;
        }
        if (document.querySelector('.color-select-trigger[aria-expanded="true"], #citySuggestMenu:not([hidden])')) {
          closeColorDropdowns();
          return;
        }
        closeDetailModal();
        closeOrderModal();
        closeOrderSuccessModal();
        closeCartDrawer();
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const detailOpen = document.getElementById("detailModal")?.classList.contains("open");
        if (isLightboxOpen() || detailOpen) {
          const activeTag = document.activeElement?.tagName;
          if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;
          if (detailGallery.length > 1) {
            e.preventDefault();
            stepGallery(e.key === "ArrowRight" ? 1 : -1);
          }
        }
      }
    });

    const productOrderForm = document.getElementById("productOrderForm");
    if (productOrderForm) {
      productOrderForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const items = getCheckoutItems();
        if (!items.length) return;

        const submitBtn = document.getElementById("productOrderSubmit");
        const alertEl = document.getElementById("productOrderAlert");
        const fd = new FormData(productOrderForm);

        const totalQty = items.reduce((acc, it) => acc + it.quantity, 0);
        const selectedMaterial = String(fd.get("material") || "");
        const pricing = calculateCheckoutPricing(items, selectedMaterial);
        const isCart = checkoutMode === "cart";
        const baseComment = String(fd.get("comment") || "").trim();
        const cur = cfg.CURRENCY || "₽";
        const deliveryCfg = window.DELIVERY_CONFIG;
        const deliveryMethod = String(fd.get("delivery_method") || "pickup");
        const deliveryCityText = String(fd.get("delivery_city") || "").trim();
        let matchedCity = null;
        let deliveryLine = "";
        let deliveryInfo = null;

        if (deliveryCfg && typeof deliveryCfg.calculateSync === "function") {
          matchedCity = deliveryCfg.findExactCity ? deliveryCfg.findExactCity(deliveryCityText) : null;
          deliveryInfo = deliveryCfg.calculateSync({
            methodId: deliveryMethod,
            city: matchedCity,
            items
          });
          if (deliveryInfo.method.needsAddress) {
            const where = matchedCity
              ? `${matchedCity.name}${matchedCity.region ? ` (${matchedCity.region})` : ""}, индекс ${matchedCity.postal}, ~${matchedCity.distKm} км`
              : (deliveryCityText || "город не указан");
            const costStr = deliveryInfo.isOversized
              ? "уточняется (нестандартный габарит > 30 кг)"
              : (deliveryInfo.cost !== null
                ? `~${deliveryInfo.cost.toLocaleString("ru-RU")} ${cur} (примерно)`
                : "уточняется");
            const weightStr = deliveryCfg.formatWeight
              ? `, вес ~${deliveryCfg.formatWeight(deliveryInfo.chargeableWeightG)}${deliveryInfo.isVolumetric ? " (объёмный)" : ""}`
              : "";
            const daysStr = deliveryInfo.days ? `, ${deliveryInfo.days}` : "";
            deliveryLine = `Доставка: ${deliveryInfo.method.fullLabel} — ${where}, ${costStr}${weightStr}${daysStr}`;
          } else {
            deliveryLine = `Получение: ${deliveryInfo.method.fullLabel}, 0 ${cur}`;
          }
        }

        const sanitizeModelUrl = (raw) => {
          const u = String(raw || "").trim();
          return /^https?:\/\/\S+$/i.test(u) ? u : "";
        };

        const payloadItems = pricing.lines.map((ln) => ({
          title: ln.product.title,
          quantity: ln.quantity,
          line_total: ln.lineTotal,
          dims: formatDimensions(ln.product) || "",
          model_url: sanitizeModelUrl(ln.product.model_url)
        }));

        const cartLines = isCart
          ? pricing.lines.map((ln) => `• ${ln.product.title} × ${ln.quantity} — ${ln.lineTotal.toLocaleString("ru-RU")} ${cur}`).join("\n")
          : "";

        const materialPriceLine = pricing.isMaterialSelected
          ? (pricing.surchargeTotal !== 0
            ? `Пересчёт под материал (${pricing.material.code}): ${pricing.surchargeTotal > 0 ? "+" : ""}${pricing.surchargeTotal.toLocaleString("ru-RU")} ${cur}`
            : `Материал: ${pricing.material.code} (базовая цена)`)
          : `Цена от базового пластика (PLA) — уточнить после выбора материала`;
        const formulaStatsLine = pricing.hasFormulaItem
          ? `Расчёт по формуле: себестоимость ~${pricing.costTotal.toLocaleString("ru-RU")} ${cur}, прибыль ~${pricing.profitTotal.toLocaleString("ru-RU")} ${cur}${pricing.extraTotal > 0 ? `, доп. наценка ${pricing.extraTotal.toLocaleString("ru-RU")} ${cur}` : ""}`
          : "";
        const grandWithDeliveryLine = deliveryInfo && deliveryInfo.cost !== null && deliveryInfo.method.needsAddress
          ? `Итого с доставкой: ~${(pricing.itemsTotal + deliveryInfo.cost).toLocaleString("ru-RU")} ${cur}`
          : "";

        const detailsText = [materialPriceLine, formulaStatsLine, deliveryLine, grandWithDeliveryLine].filter(Boolean).join("\n");
        const fallbackComment = [
          cartLines ? `Состав заказа:\n${cartLines}` : "",
          detailsText ? `Детали:\n${detailsText}` : "",
          baseComment ? `Комментарий покупателя:\n${baseComment}` : ""
        ].filter(Boolean).join("\n\n");
        const singleLine = !isCart ? pricing.lines[0] : null;
        const dims = singleLine ? formatDimensions(singleLine.product) : "";

        const payload = {
          order_type: isCart ? "Корзина" : "Каталог",
          product_title: isCart
            ? `Заказ из корзины (${items.length} поз., ${totalQty} шт.)`
            : (dims ? `${singleLine.product.title} (${dims})` : singleLine.product.title),
          model_url: !isCart ? sanitizeModelUrl(singleLine.product.model_url) : "",
          items: payloadItems,
          price: isCart ? pricing.itemsTotal : singleLine.unitPrice,
          quantity: isCart ? totalQty : singleLine.quantity,
          material: selectedMaterial,
          color: String(fd.get("color") || "").trim(),
          delivery_method: deliveryInfo ? deliveryInfo.method.label : "",
          delivery_city: matchedCity ? matchedCity.name : deliveryCityText,
          delivery_postal: matchedCity ? matchedCity.postal : "",
          delivery_weight_g: deliveryInfo ? deliveryInfo.chargeableWeightG : 0,
          delivery_cost: deliveryInfo && deliveryInfo.cost !== null ? deliveryInfo.cost : 0,
          customer_name: String(fd.get("customer_name") || "").trim(),
          customer_contact: String(fd.get("customer_contact") || "").trim(),
          details: detailsText,
          customer_comment: baseComment,
          comment: fallbackComment,
          website: String(fd.get("website") || "").trim()
        };

        submitBtn.disabled = true;
        submitBtn.textContent = "Отправляем...";

        try {
          await submitOrder(payload);
          const ecomItems = isCart && Array.isArray(payload.items)
            ? payload.items.map((it) => ({ id: it.id || it.title, title: it.title, category: "Каталог", price: it.price, quantity: it.quantity || 1 }))
            : [{ id: payload.product_title, title: payload.product_title, category: "Каталог", price: payload.price, quantity: payload.quantity || 1 }];
          window.K3D_METRIKA?.purchase(`cat-${Date.now()}`, ecomItems, payload.price, "order_submit");
          if (isCart) {
            cart = [];
            saveCart();
            updateCartUI();
          }
          productOrderForm.reset();
          resetColorDropdown("orderColor");
          resetMaterialDropdown("orderMaterial");
          resetDeliveryUI();
          refreshOrderSummary();
          closeOrderModal();
          openOrderSuccessModal();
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
          comment: String(fd.get("comment") || "").trim(),
          website: String(fd.get("website") || "").trim()
        };

        submitBtn.disabled = true;
        submitBtn.textContent = "Отправляем...";

        try {
          await submitOrder(payload);
          window.K3D_METRIKA?.reachGoal("custom_order_submit");
          showAlert(alertEl, "success", "Заявка отправлена в Telegram. Рассчитаем стоимость и ответим вам.");
          customForm.reset();
          resetColorDropdown("customColor");
          resetMaterialDropdown("customMaterial");
        } catch (err) {
          console.error(err);
          const msg = err.message === "COOLDOWN"
            ? "Подождите 15 секунд перед повторной отправкой заявки."
            : "Не удалось отправить заявку. Попробуйте ещё раз чуть позже.";
          showAlert(alertEl, "error", msg);
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = "Отправить заявку";
        }
      });
    }
  }

  // =========================================================
  // INTERACTIVE DOT-MATRIX WORDMARK (ALIGNED ROUND DOTS)
  // =========================================================
  function initBrandDots() {
    const canvas = document.getElementById("brandDotsCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const text = (cfg.SHOP_NAME || "KONTUR 3D").toUpperCase();

    // Precision 15-row geometric dot-matrix glyphs (uniform 3-dot stroke, exact symmetry)
    const GLYPHS = {
      " ": [
        "...",
        "...",
        "...",
        "...",
        "...",
        "...",
        "...",
        "...",
        "...",
        "...",
        "...",
        "...",
        "...",
        "...",
        "..."
      ],
      K: [
        "###.....###",
        "###....###.",
        "###...###..",
        "###..###...",
        "###.###....",
        "######.....",
        "#####......",
        "######.....",
        "###.###....",
        "###..###...",
        "###...###..",
        "###....###.",
        "###.....###",
        "###.....###",
        "###.....###"
      ],
      O: [
        "..#######..",
        ".#########.",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        ".#########.",
        "..#######.."
      ],
      N: [
        "###.....###",
        "####....###",
        "#####...###",
        "######..###",
        "###.###.###",
        "###.###.###",
        "###..######",
        "###..######",
        "###...#####",
        "###....####",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###"
      ],
      T: [
        "###########",
        "###########",
        "....###....",
        "....###....",
        "....###....",
        "....###....",
        "....###....",
        "....###....",
        "....###....",
        "....###....",
        "....###....",
        "....###....",
        "....###....",
        "....###....",
        "....###...."
      ],
      U: [
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        ".#########.",
        "..#######.."
      ],
      R: [
        "#########..",
        "##########.",
        "###....####",
        "###.....###",
        "###.....###",
        "###....####",
        "##########.",
        "#########..",
        "###...###..",
        "###....###.",
        "###....###.",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###"
      ],
      "3": [
        "..#######..",
        ".#########.",
        "###.....###",
        "........###",
        "........###",
        ".......###.",
        "...######..",
        "...######..",
        ".......###.",
        "........###",
        "........###",
        "###.....###",
        "###.....###",
        ".#########.",
        "..#######.."
      ],
      D: [
        "########...",
        "#########..",
        "###...####.",
        "###....###.",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###",
        "###....###.",
        "###...####.",
        "#########..",
        "########..."
      ],
      I: [
        "#######",
        "#######",
        "..###..",
        "..###..",
        "..###..",
        "..###..",
        "..###..",
        "..###..",
        "..###..",
        "..###..",
        "..###..",
        "..###..",
        "..###..",
        "#######",
        "#######"
      ],
      S: [
        "..#######..",
        ".#########.",
        "###.....###",
        "###........",
        "###........",
        ".####......",
        "..######...",
        "...#####...",
        "...######..",
        "......####.",
        "........###",
        "........###",
        "###.....###",
        ".#########.",
        "..#######.."
      ],
      C: [
        "..#######..",
        ".#########.",
        "###.....###",
        "###........",
        "###........",
        "###........",
        "###........",
        "###........",
        "###........",
        "###........",
        "###........",
        "###........",
        "###.....###",
        ".#########.",
        "..#######.."
      ],
      A: [
        "....###....",
        "...#####...",
        "...#####...",
        "..###.###..",
        "..###.###..",
        ".###...###.",
        ".###...###.",
        ".###...###.",
        "###.....###",
        "###########",
        "###########",
        "###.....###",
        "###.....###",
        "###.....###",
        "###.....###"
      ]
    };

    let w = 0;
    let h = 0;
    let particles = [];
    let isVisible = true;

    const pointer = { x: -9999, y: -9999, vx: 0, vy: 0, active: false };

    function buildParticles() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      w = Math.max(280, Math.round(rect.width || 1100));
      h = Math.max(92, Math.round(rect.height || 148));
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      particles = [];
      const chars = text.split("");
      const allKnown = chars.length > 0 && chars.every((ch) => GLYPHS[ch]);

      if (allKnown) {
        const rows = 15;
        const gapCols = 3;
        let totalCols = 0;
        chars.forEach((ch, idx) => {
          totalCols += GLYPHS[ch][0].length + (idx < chars.length - 1 ? gapCols : 0);
        });

        const padX = Math.max(12, w * 0.03);
        const padY = 40;
        const step = Math.min((w - padX * 2) / (totalCols - 1), (h - padY * 2) / (rows - 1));
        const dotR = Math.max(1.1, step * 0.31);
        const gridW = (totalCols - 1) * step;
        const gridH = (rows - 1) * step;
        const startX = (w - gridW) * 0.5;
        const startY = (h - gridH) * 0.5;

        let colCursor = 0;
        chars.forEach((ch) => {
          const glyph = GLYPHS[ch];
          const gCols = glyph[0].length;
          for (let r = 0; r < rows; r++) {
            const line = glyph[r];
            for (let c = 0; c < gCols; c++) {
              if (line[c] === "#") {
                const ox = startX + (colCursor + c) * step;
                const oy = startY + r * step;
                particles.push({ ox, oy, x: ox, y: oy, vx: 0, vy: 0, r: dotR });
              }
            }
          }
          colCursor += gCols + gapCols;
        });
      } else {
        // Fallback for custom names: area-averaged sampling centered on an even grid
        const off = document.createElement("canvas");
        off.width = w;
        off.height = h;
        const octx = off.getContext("2d");

        let fontSize = Math.min(h * 0.88, w / Math.max(4, text.length * 0.62));
        octx.font = `700 ${Math.round(fontSize)}px Inter, "Arial Black", Arial, sans-serif`;
        const measured = octx.measureText(text).width;
        if (measured > w * 0.92) {
          fontSize *= (w * 0.92) / measured;
          octx.font = `700 ${Math.round(fontSize)}px Inter, "Arial Black", Arial, sans-serif`;
        }

        octx.fillStyle = "#ffffff";
        octx.textAlign = "center";
        octx.textBaseline = "middle";
        octx.fillText(text, Math.round(w / 2), Math.round(h / 2));

        const imgData = octx.getImageData(0, 0, w, h).data;
        const step = w < 640 ? 4 : 6;
        const dotR = step * 0.31;
        const offX = ((w % step) * 0.5) | 0;
        const offY = ((h % step) * 0.5) | 0;

        for (let gy = offY; gy <= h - step; gy += step) {
          for (let gx = offX; gx <= w - step; gx += step) {
            let sum = 0;
            let count = 0;
            for (let sy = 0; sy < step; sy++) {
              for (let sx = 0; sx < step; sx++) {
                sum += imgData[((gy + sy) * w + (gx + sx)) * 4 + 3];
                count++;
              }
            }
            if (sum / count > 110) {
              const ox = gx + step * 0.5;
              const oy = gy + step * 0.5;
              particles.push({ ox, oy, x: ox, y: oy, vx: 0, vy: 0, r: dotR });
            }
          }
        }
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

    function animate() {
      if (isVisible) {
        ctx.clearRect(0, 0, w, h);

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
              const force = 1 - dist / radius;
              const push = force * force * 14;
              const nx = dx / dist;
              const ny = dy / dist;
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
            const rCol = Math.round(239 - 38 * glow);
            const gCol = Math.round(234 - 70 * glow);
            const bCol = Math.round(224 - 132 * glow);
            ctx.fillStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${(0.9 + 0.1 * glow).toFixed(2)})`;
          } else {
            ctx.fillStyle = "rgba(239, 234, 224, 0.9)";
          }

          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }

        pointer.vx *= 0.72;
        pointer.vy *= 0.72;
      }

      requestAnimationFrame(animate);
    }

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


  function initMobileMenu() {
    const toggle = document.getElementById("menuToggle");
    const menu = document.getElementById("mobileMenu");
    if (!toggle || !menu) return;
    toggle.addEventListener("click", () => {
      const open = menu.classList.toggle("open");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
    menu.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        menu.classList.remove("open");
        toggle.setAttribute("aria-expanded", "false");
      });
    });
  }

  // =========================================================
  // FALLING SNOW SCOPED INSIDE THE FIR-GREEN HERO
  // =========================================================
  function initHeroSnow() {
    const canvas = document.getElementById("heroSnowCanvas");
    const hero = document.getElementById("heroSection");
    if (!canvas || !hero) return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const ctx = canvas.getContext("2d");
    let w = 0;
    let h = 0;
    let flakes = [];
    let isVisible = true;

    function makeFlake(randomY) {
      const depth = Math.random();
      const r = 0.8 + depth * 2.1;
      return {
        x: Math.random() * w,
        y: randomY ? Math.random() * h : -8,
        r,
        alpha: 0.24 + depth * 0.56,
        vy: 0.28 + depth * 0.55,
        drift: Math.random() * Math.PI * 2,
        sway: 0.18 + depth * 0.42
      };
    }

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = hero.getBoundingClientRect();
      w = Math.max(300, Math.round(rect.width || window.innerWidth));
      h = Math.max(400, Math.round(rect.height || 760));
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const target = Math.max(40, Math.min(110, Math.round((w * h) / 11000)));
      while (flakes.length < target) flakes.push(makeFlake(true));
      flakes.length = target;
    }

    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((entries) => {
        isVisible = entries[0].isIntersecting;
      }, { threshold: 0.01 });
      io.observe(hero);
    }

    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resize, 150);
    });

    function tick() {
      if (isVisible) {
        ctx.clearRect(0, 0, w, h);
        for (let i = 0; i < flakes.length; i++) {
          const f = flakes[i];
          f.drift += 0.011;
          f.x += Math.sin(f.drift) * f.sway * 0.7;
          f.y += f.vy;
          if (f.y > h + 8) {
            flakes[i] = makeFlake(false);
            continue;
          }
          if (f.x < -8) f.x = w + 8;
          else if (f.x > w + 8) f.x = -8;
          ctx.fillStyle = `rgba(239, 234, 224, ${f.alpha.toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      requestAnimationFrame(tick);
    }

    resize();
    requestAnimationFrame(tick);
  }

  // =========================================================
  // INTERACTIVE MATERIAL TEXTURE CARDS (from materials-library.js)
  // =========================================================
  function initMaterialsSection() {
    const grid = document.getElementById("materialsGrid");
    const lib = window.MATERIALS_LIBRARY;
    if (!grid || !lib || !Array.isArray(lib.sections)) return;

    const currency = (lib.meta && lib.meta.currency) || cfg.CURRENCY || "₽";
    const weightG = 100;
    const selected = {};

    function getSection(secId) {
      return lib.sections.find((s) => s.id === secId);
    }

    function renderMaterialCard(sec) {
      const card = document.getElementById(`mat-card-${sec.id}`);
      if (!card) return;

      const st = selected[sec.id];
      const item = sec.items[st.itemIdx] || sec.items[0];
      const color = (item.colors && (item.colors[st.colorIdx] || item.colors[0])) || { name: "Стандартный", hex: "#4a4d52" };
      const total = Math.round(item.pricePerG * weightG);

      const inStock = item.inStock !== false;
      const stockText = item.stockLabel || (inStock ? "В наличии" : "Под заказ");

      card.style.setProperty("--mat-hex", color.hex);
      card.innerHTML = `
        <div class="mat-card-head">
          <div>
            <h3 class="mat-card-heading">${escapeHtml(sec.title)}</h3>
            <p class="mat-card-subtitle">${escapeHtml(sec.subtitle)}</p>
          </div>
          <span class="mat-stock-badge ${inStock ? "is-instock" : "is-preorder"}">${escapeHtml(stockText)}</span>
        </div>

        <div class="texture-window" data-finish="${escapeHtml(item.finish)}" title="${escapeHtml(item.textureLabel)}"></div>

        <div class="mat-control-block">
          <label for="mat-sel-${escapeHtml(sec.id)}">
            <span>Пластик</span>
            <span class="mat-texture-hint">${escapeHtml(item.textureLabel)}</span>
          </label>
          <div class="color-select-wrap" data-mat-dropdown="plastic">
            <button type="button" id="mat-sel-${escapeHtml(sec.id)}" class="text-select color-select-trigger" data-mat-dd-trigger aria-haspopup="listbox" aria-expanded="false">
              <span class="color-select-value">
                <span class="mat-stock-dot ${inStock ? "is-instock" : "is-preorder"}" aria-hidden="true"></span>
                <span class="color-select-label">${escapeHtml(item.code)}</span>
              </span>
              <svg class="color-select-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
            </button>
            <div class="color-select-menu" role="listbox" aria-label="Выбор пластика" hidden>
              ${sec.items.map((it, idx) => {
                const itInStock = it.inStock !== false;
                const itStock = it.stockLabel || (itInStock ? "В наличии" : "Под заказ");
                return `
                  <button
                    type="button"
                    class="color-select-option ${idx === st.itemIdx ? "active" : ""}"
                    role="option"
                    aria-selected="${idx === st.itemIdx ? "true" : "false"}"
                    data-mat-pick="${escapeHtml(sec.id)}"
                    data-item-idx="${idx}"
                  >
                    <span class="mat-opt-main">
                      <span class="mat-stock-dot ${itInStock ? "is-instock" : "is-preorder"}" aria-hidden="true"></span>
                      <span>${escapeHtml(it.code)}</span>
                    </span>
                    <span class="mat-option-meta">${escapeHtml(itStock)} · ${escapeHtml(it.pricePerG)} ${escapeHtml(currency)}/г</span>
                  </button>
                `;
              }).join("")}
            </div>
          </div>
        </div>

        <div class="mat-control-block">
          <label for="mat-col-${escapeHtml(sec.id)}">
            <span>${inStock ? "Цвета в наличии" : "Цвета (под заказ)"}</span>
          </label>
          <div class="color-select-wrap" data-mat-dropdown="color">
            <button type="button" id="mat-col-${escapeHtml(sec.id)}" class="text-select color-select-trigger" data-mat-dd-trigger aria-haspopup="listbox" aria-expanded="false">
              <span class="color-select-value">
                <span class="color-swatch-dot" style="background:${escapeHtml(color.hex)}" aria-hidden="true"></span>
                <span class="color-select-label">${escapeHtml(color.name)}</span>
              </span>
              <svg class="color-select-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
            </button>
            <div class="color-select-menu" role="listbox" aria-label="Палитра цветов пластика" hidden>
              ${item.colors.map((c, idx) => `
                <button
                  type="button"
                  class="color-select-option ${idx === st.colorIdx ? "active" : ""}"
                  role="option"
                  aria-selected="${idx === st.colorIdx ? "true" : "false"}"
                  data-mat-color="${escapeHtml(sec.id)}"
                  data-color-idx="${idx}"
                >
                  <span class="color-swatch-dot" style="background:${escapeHtml(c.hex)}" aria-hidden="true"></span>
                  <span>${escapeHtml(c.name)}</span>
                </button>
              `).join("")}
            </div>
          </div>
        </div>

        <div class="mat-price-panel">
          <div class="material-price">${escapeHtml(item.pricePerG)} ${escapeHtml(currency)}<span>/ г</span></div>
          ${weightG > 1 ? `<div class="mat-price-total">~${total.toLocaleString("ru-RU")} ${escapeHtml(currency)}<small>за ${weightG} г</small></div>` : ""}
        </div>

        <div class="mat-buyer-info">
          <div class="mat-heat-line">
            <span>Термостойкость:</span>
            <span class="mat-heat-badge">${escapeHtml(item.heat)}</span>
          </div>
          <p>${escapeHtml(item.summary)}</p>
          <div class="mat-uses-line"><strong>Подойдёт для:</strong> ${escapeHtml(item.uses)}</div>
        </div>
      `;
    }

    function renderAllMaterials() {
      lib.sections.forEach(renderMaterialCard);
    }

    grid.innerHTML = "";
    lib.sections.forEach((sec) => {
      const defIdx = Math.max(0, sec.items.findIndex((it) => it.id === sec.defaultItemId));
      selected[sec.id] = { itemIdx: defIdx, colorIdx: 0 };

      const card = document.createElement("article");
      card.id = `mat-card-${sec.id}`;
      card.className = `material-card${sec.featured ? " featured" : ""}`;
      grid.appendChild(card);
    });

    grid.addEventListener("click", (e) => {
      const trigger = e.target.closest("[data-mat-dd-trigger]");
      if (trigger) {
        e.stopPropagation();
        const wrap = trigger.closest("[data-mat-dropdown]");
        const menu = wrap?.querySelector(".color-select-menu");
        if (!wrap || !menu) return;
        const isOpen = trigger.getAttribute("aria-expanded") === "true";
        closeColorDropdowns(wrap);
        trigger.setAttribute("aria-expanded", isOpen ? "false" : "true");
        menu.hidden = isOpen;
        return;
      }

      const plasticOpt = e.target.closest("[data-mat-pick]");
      if (plasticOpt) {
        const secId = plasticOpt.dataset.matPick;
        const sec = getSection(secId);
        if (!sec) return;
        selected[secId].itemIdx = parseInt(plasticOpt.dataset.itemIdx, 10) || 0;
        selected[secId].colorIdx = 0;
        renderMaterialCard(sec);
        return;
      }

      const colorOpt = e.target.closest("[data-mat-color]");
      if (colorOpt) {
        const secId = colorOpt.dataset.matColor;
        const sec = getSection(secId);
        if (!sec) return;
        selected[secId].colorIdx = parseInt(colorOpt.dataset.colorIdx, 10) || 0;
        renderMaterialCard(sec);
      }
    });

    renderAllMaterials();
  }

  // =========================================================
  // ORDER FORM MATERIAL DROPDOWNS (synced with MATERIALS_LIBRARY)
  // =========================================================
  function initOrderMaterialDropdowns() {
    const wraps = document.querySelectorAll("[data-material-dropdown]");
    if (!wraps.length) return;

    const lib = window.MATERIALS_LIBRARY;
    const currency = (lib && lib.meta && lib.meta.currency) || cfg.CURRENCY || "₽";
    const items = [];
    if (lib && Array.isArray(lib.sections)) {
      lib.sections.forEach((sec) => {
        (sec.items || []).forEach((it) => {
          const stLbl = it.stockLabel || (it.inStock !== false ? "В наличии" : "Под заказ");
          items.push({
            value: it.code,
            label: it.code,
            meta: it.pricePerG ? `${stLbl} · ${it.pricePerG} ${currency}/г` : stLbl
          });
        });
      });
    }

    const resetFns = new Map();
    let renderOrderMenuFn = null;

    wraps.forEach((wrap) => {
      const targetId = wrap.dataset.materialDropdown;
      const isOrderMat = targetId === "orderMaterial";
      const hiddenInput = document.getElementById(targetId);
      const trigger = wrap.querySelector(".color-select-trigger");
      const menu = wrap.querySelector(".color-select-menu");
      const labelEl = trigger?.querySelector(".color-select-label");
      const defaultLabel = wrap.dataset.defaultLabel || "Помогите выбрать";
      const defaultValue = wrap.dataset.defaultValue || "Не знаю, помогите выбрать";
      if (!trigger || !menu || !labelEl) return;

      function buildOptionsHtml() {
        const checkoutItems = isOrderMat ? getCheckoutItems() : [];
        const pCfg = window.PRICING_CONFIG;
        const hasFormula = isOrderMat && pCfg && checkoutItems.some((it) => pCfg.hasFormulaInputs(it.product));
        const currentVal = hiddenInput ? hiddenInput.value : defaultValue;

        const allOpts = [
          { value: defaultValue, label: defaultLabel, meta: isOrderMat && hasFormula ? "базовая" : "" },
          ...items.map((it) => {
            if (!isOrderMat || !hasFormula) return it;
            const calc = calculateCheckoutPricing(checkoutItems, it.value);
            const diff = calc.surchargeTotal;
            return {
              ...it,
              meta: diff > 0
                ? `+${diff.toLocaleString("ru-RU")} ${currency}`
                : (diff < 0 ? `${diff.toLocaleString("ru-RU")} ${currency}` : "базовая")
            };
          })
        ];

        menu.innerHTML = allOpts
          .map((opt) => {
            const active = opt.value === currentVal;
            return `
              <button
                type="button"
                class="color-select-option ${active ? "active" : ""}"
                role="option"
                aria-selected="${active ? "true" : "false"}"
                data-mat-opt-val="${escapeHtml(opt.value)}"
                data-mat-opt-label="${escapeHtml(opt.label)}"
              >
                <span>${escapeHtml(opt.label)}</span>
                ${opt.meta ? `<span class="mat-option-meta">${escapeHtml(opt.meta)}</span>` : ""}
              </button>
            `;
          })
          .join("");
      }

      if (isOrderMat) renderOrderMenuFn = buildOptionsHtml;
      buildOptionsHtml();

      function setDefault() {
        if (hiddenInput) hiddenInput.value = defaultValue;
        labelEl.textContent = defaultLabel;
        menu.querySelectorAll(".color-select-option").forEach((o, idx) => {
          const active = idx === 0;
          o.classList.toggle("active", active);
          o.setAttribute("aria-selected", active ? "true" : "false");
        });
      }

      resetFns.set(targetId, setDefault);

      trigger.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = trigger.getAttribute("aria-expanded") === "true";
        closeColorDropdowns(wrap);
        if (!isOpen && isOrderMat) buildOptionsHtml();
        trigger.setAttribute("aria-expanded", isOpen ? "false" : "true");
        menu.hidden = isOpen;
        if (!isOpen) revealDropdownMenu(menu);
      });

      menu.addEventListener("click", (e) => {
        const opt = e.target.closest("[data-mat-opt-val]");
        if (!opt) return;
        menu.querySelectorAll(".color-select-option").forEach((o) => {
          const active = o === opt;
          o.classList.toggle("active", active);
          o.setAttribute("aria-selected", active ? "true" : "false");
        });
        if (hiddenInput) hiddenInput.value = opt.dataset.matOptVal || defaultValue;
        labelEl.textContent = opt.dataset.matOptLabel || defaultLabel;
        trigger.setAttribute("aria-expanded", "false");
        menu.hidden = true;
        if (isOrderMat) {
          renderModalProductSummary();
          refreshOrderSummary();
        }
      });
    });

    resetMaterialDropdown = (id) => {
      const fn = resetFns.get(id);
      if (fn) fn();
    };
    refreshOrderMaterialOptions = () => {
      if (renderOrderMenuFn) renderOrderMenuFn();
    };
  }

  // =========================================================
  // ORDER MODAL DELIVERY ESTIMATOR (all 1 117 RF cities + live Pochta)
  // =========================================================
  function initOrderDelivery() {
    const dCfg = window.DELIVERY_CONFIG;
    const methodInput = document.getElementById("orderDeliveryMethod");
    const methodBtns = document.querySelectorAll("[data-delivery-method]");
    const addrFields = document.getElementById("deliveryAddressFields");
    const cityWrap = document.querySelector("[data-city-autocomplete]");
    const cityInput = document.getElementById("orderDeliveryCity");
    const postalInput = document.getElementById("orderDeliveryPostal");
    const cityMenu = document.getElementById("citySuggestMenu");
    const qtyInput = document.getElementById("orderQty");
    const summaryBox = document.getElementById("orderSummaryBox");
    if (!dCfg || !methodInput || !summaryBox) return;

    const currency = cfg.CURRENCY || "₽";
    let selectedCity = null;
    let calcToken = 0;

    function updateCityHint() {}

    function renderSummary(calc, isLoading = false) {
      const items = getCheckoutItems();
      const totalQty = items.reduce((acc, it) => acc + it.quantity, 0);
      const pricing = calculateCheckoutPricing(items, getOrderMaterialCode());
      const itemsLabel = checkoutMode === "cart" ? `Товары (${totalQty} шт.)` : `Товар × ${totalQty}`;
      const surchargeRow = pricing.surchargeTotal > 0
        ? `
          <div class="order-summary-row">
            <span>Доплата за материал (${escapeHtml(pricing.material.code)})</span>
            <span>+${pricing.surchargeTotal.toLocaleString("ru-RU")} ${escapeHtml(currency)}</span>
          </div>
        `
        : "";
      const matHint = !pricing.isMaterialSelected
        ? "Цена от базового пластика (PLA) — точную стоимость уточним после выбора материала."
        : "";

      if (!calc.method.needsAddress) {
        summaryBox.innerHTML = `
          <div class="order-summary-row">
            <span>${escapeHtml(itemsLabel)}</span>
            <span>${pricing.baseTotal.toLocaleString("ru-RU")} ${escapeHtml(currency)}</span>
          </div>
          ${surchargeRow}
          <div class="order-summary-row">
            <span>Самовывоз (${escapeHtml(dCfg.originCity)})</span>
            <span>0 ${escapeHtml(currency)}</span>
          </div>
          <div class="order-summary-row order-summary-total">
            <span>${pricing.isMaterialSelected ? "Итого" : "Итого от"}</span>
            <span>${pricing.itemsTotal.toLocaleString("ru-RU")} ${escapeHtml(currency)}</span>
          </div>
          ${matHint ? `<div class="order-summary-note">${escapeHtml(matHint)}</div>` : ""}
        `;
        return;
      }

      if (calc.cost === null) {
        const noteParts = [matHint, calc.note].filter(Boolean).join(" ");
        const deliveryStatus = calc.isOversized ? "по запросу" : "укажите город";
        summaryBox.innerHTML = `
          <div class="order-summary-row">
            <span>${escapeHtml(itemsLabel)}</span>
            <span>${pricing.baseTotal.toLocaleString("ru-RU")} ${escapeHtml(currency)}</span>
          </div>
          ${surchargeRow}
          <div class="order-summary-row">
            <span>${escapeHtml(calc.days ? `${calc.method.label} · ${calc.days}` : calc.method.label)}</span>
            <span>${deliveryStatus}</span>
          </div>
          ${noteParts ? `<div class="order-summary-note">${escapeHtml(noteParts)}</div>` : ""}
        `;
        return;
      }

      const prefix = calc.isEstimate ? "~" : "";
      const deliveryVal = isLoading
        ? "считаем..."
        : `${prefix}${calc.cost.toLocaleString("ru-RU")} ${currency}`;
      const grandTotal = pricing.itemsTotal + calc.cost;
      const deliveryDesc = calc.days
        ? `${calc.method.label} · ${calc.days}`
        : calc.method.label;
      const noteCls = calc.isLive ? "order-summary-note order-summary-live" : "order-summary-note";
      const noteParts = [matHint, calc.note].filter(Boolean).join(" ");

      summaryBox.innerHTML = `
        <div class="order-summary-row">
          <span>${escapeHtml(itemsLabel)}</span>
          <span>${pricing.baseTotal.toLocaleString("ru-RU")} ${escapeHtml(currency)}</span>
        </div>
        ${surchargeRow}
        <div class="order-summary-row">
          <span>${escapeHtml(deliveryDesc)}</span>
          <span>${escapeHtml(deliveryVal)}</span>
        </div>
        <div class="order-summary-row order-summary-total">
          <span>${pricing.isMaterialSelected ? "Итого примерно" : "Итого примерно от"}</span>
          <span>~${grandTotal.toLocaleString("ru-RU")} ${escapeHtml(currency)}</span>
        </div>
        ${noteParts ? `<div class="${noteCls}">${escapeHtml(noteParts)}</div>` : ""}
      `;
    }

    async function updateSummary() {
      const token = ++calcToken;
      const items = getCheckoutItems();
      const methodId = methodInput.value || "pickup";
      const syncCalc = dCfg.calculateSync({ methodId, city: selectedCity, items });
      const needsLive = methodId === "pochta" && selectedCity && selectedCity.postal && !syncCalc.isLive;
      renderSummary(syncCalc, needsLive);

      if (needsLive) {
        const liveCalc = await dCfg.calculateAsync({ methodId, city: selectedCity, items });
        if (token === calcToken) {
          renderSummary(liveCalc, false);
        }
      }
    }

    function renderCitySuggestions(query) {
      if (!cityMenu) return;
      const matches = dCfg.searchCities(query, 8);
      if (!matches.length) {
        cityMenu.innerHTML = `<div class="order-summary-note" style="padding: 8px;">Город не найден</div>`;
      } else {
        cityMenu.innerHTML = matches
          .map((c) => `
            <button
              type="button"
              class="color-select-option"
              role="option"
              data-city-name="${escapeHtml(c.name)}"
              data-city-region="${escapeHtml(c.region)}"
              data-city-postal="${escapeHtml(c.postal)}"
              data-city-dist="${escapeHtml(c.distKm)}"
            >
              <span>${escapeHtml(c.name)}</span>
              ${c.region ? `<span class="mat-option-meta">${escapeHtml(c.region)}</span>` : ""}
            </button>
          `)
          .join("");
      }
      closeColorDropdowns(cityWrap);
      cityMenu.hidden = false;
      revealDropdownMenu(cityMenu);
    }

    function setMethod(methodId) {
      const method = dCfg.methods.find((m) => m.id === methodId) || dCfg.methods[0];
      methodInput.value = method.id;
      methodBtns.forEach((btn) => {
        const active = btn.dataset.deliveryMethod === method.id;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-checked", active ? "true" : "false");
      });
      if (addrFields) {
        addrFields.style.display = method.needsAddress ? "" : "none";
      }
      const explainerBody = document.getElementById("deliveryExplainerBody");
      if (explainerBody && method.needsAddress) {
        const carrierLead = method.id === "pochta"
          ? "Отправляем Почтой России."
          : "Отправляем СДЭКом.";
        explainerBody.innerHTML = `<strong>${carrierLead}</strong> Точную стоимость доставки мы сообщим после того, как обработаем и рассчитаем вашу заявку.`;
      }
      if (!method.needsAddress) {
        closeColorDropdowns();
      } else if (!selectedCity && cityInput) {
        cityInput.focus();
      }
      updateSummary();
    }

    methodBtns.forEach((btn) => {
      btn.addEventListener("click", () => setMethod(btn.dataset.deliveryMethod));
    });

    cityInput?.addEventListener("focus", () => {
      renderCitySuggestions(cityInput.value);
    });

    cityInput?.addEventListener("input", () => {
      const val = cityInput.value;
      const exact = dCfg.findExactCity(val);
      selectedCity = exact;
      if (postalInput) postalInput.value = exact ? exact.postal : "";
      updateCityHint();
      renderCitySuggestions(val);
      updateSummary();
    });

    cityMenu?.addEventListener("click", (e) => {
      const opt = e.target.closest("[data-city-name]");
      if (!opt) return;
      selectedCity = {
        name: opt.dataset.cityName || "",
        region: opt.dataset.cityRegion || "",
        postal: opt.dataset.cityPostal || "",
        distKm: Number(opt.dataset.cityDist) || 0
      };
      if (cityInput) cityInput.value = selectedCity.name;
      if (postalInput) postalInput.value = selectedCity.postal;
      cityMenu.hidden = true;
      updateCityHint();
      updateSummary();
    });

    qtyInput?.addEventListener("input", () => {
      refreshOrderMaterialOptions();
      updateSummary();
    });

    resetDeliveryUI = () => {
      calcToken++;
      selectedCity = null;
      if (cityInput) cityInput.value = "";
      if (postalInput) postalInput.value = "";
      if (cityMenu) cityMenu.hidden = true;
      const explainer = document.getElementById("deliveryExplainer");
      if (explainer) explainer.open = false;
      updateCityHint();
      setMethod("pickup");
    };
    refreshOrderSummary = updateSummary;

    resetDeliveryUI();
  }

  loadCart();
  initBranding();
  initMobileMenu();
  initHeroSnow();
  initHero3D();
  // =========================================================
  // HERO SLIDESHOW (Slide 1: Studio / Slide 2: 3D City Map)
  // =========================================================
  function initHeroSlideshow() {
    const root = document.getElementById("heroSlideshow");
    if (!root) return;
    const slides = Array.from(root.querySelectorAll("[data-hero-slide]"));
    const dots = Array.from(root.querySelectorAll("[data-hero-dot]"));
    const prevBtn = document.getElementById("heroSlidePrev");
    const nextBtn = document.getElementById("heroSlideNext");
    if (slides.length <= 1) return;

    const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let activeIdx = 0;
    let autoTimer = null;
    let hovered = false;

    // Sync slide 2 title with map-config.json tool_name if available
    fetch(`./map-config.json?t=${Date.now()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((cfgData) => {
        const el = document.getElementById("heroMapSlideTitle");
        if (el && cfgData && cfgData.tool_name) {
          el.textContent = cfgData.tool_name;
        }
      })
      .catch(() => {});

    function showSlide(nextIdx) {
      activeIdx = (nextIdx + slides.length) % slides.length;
      slides.forEach((s, i) => {
        const active = i === activeIdx;
        s.classList.toggle("active", active);
        s.setAttribute("aria-hidden", active ? "false" : "true");
        const vid = s.querySelector("video");
        if (vid) {
          if (active && !reducedMotion) {
            vid.play().catch(() => {});
          } else {
            vid.pause();
          }
        }
      });
      dots.forEach((d, i) => {
        const active = i === activeIdx;
        d.classList.toggle("active", active);
        d.setAttribute("aria-selected", active ? "true" : "false");
      });
    }

    function restartAuto() {
      if (autoTimer) clearInterval(autoTimer);
      if (reducedMotion || hovered) return;
      autoTimer = setInterval(() => showSlide(activeIdx + 1), 7000);
    }

    prevBtn?.addEventListener("click", () => {
      showSlide(activeIdx - 1);
      restartAuto();
    });
    nextBtn?.addEventListener("click", () => {
      showSlide(activeIdx + 1);
      restartAuto();
    });
    dots.forEach((d) => {
      d.addEventListener("click", () => {
        showSlide(Number(d.dataset.heroDot) || 0);
        restartAuto();
      });
    });

    root.addEventListener("mouseenter", () => {
      hovered = true;
      if (autoTimer) clearInterval(autoTimer);
    });
    root.addEventListener("mouseleave", () => {
      hovered = false;
      restartAuto();
    });

    restartAuto();
  }

  function initCustomOrderCenterScroll() {
    function scrollToCustomOrder(behavior = "smooth") {
      const section = document.getElementById("custom-order");
      const card = section?.querySelector(".custom-band") || section;
      if (!card) return;
      const headerH = document.querySelector(".site-header")?.offsetHeight || 57;
      const rect = card.getBoundingClientRect();
      const availH = window.innerHeight - headerH;
      const targetTop = rect.height < availH
        ? window.scrollY + rect.top - headerH - (availH - rect.height) / 2
        : window.scrollY + rect.top - headerH - 24;
      window.scrollTo({ top: Math.max(0, Math.round(targetTop)), behavior });
    }

    document.querySelectorAll('a[href="#custom-order"]').forEach((link) => {
      link.addEventListener("click", (e) => {
        e.preventDefault();
        scrollToCustomOrder("smooth");
        if (window.location.hash !== "#custom-order") {
          history.replaceState(null, "", "#custom-order");
        }
      });
    });

    if (window.location.hash === "#custom-order") {
      setTimeout(() => scrollToCustomOrder("auto"), 120);
    }
    return scrollToCustomOrder;
  }

  initBrandDots();
  initHeroSlideshow();
  const scrollToCustomOrder = initCustomOrderCenterScroll();
  initColorPalettes();
  initOrderMaterialDropdowns();
  initOrderDelivery();
  initMaterialsSection();
  bindEvents();
  loadCategories();
  loadProducts().finally(() => {
    if (window.location.hash === "#custom-order" && typeof scrollToCustomOrder === "function") {
      requestAnimationFrame(() => scrollToCustomOrder("auto"));
    }
  });
})();
