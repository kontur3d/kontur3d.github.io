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
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450" viewBox="0 0 600 450">
      <rect width="600" height="450" fill="#ede7db"/>
      ${art}
      <text x="300" y="416" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="14" fill="#776e63">${safeLabel}</text>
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
        const stockTag = p.in_stock === false
          ? `<span class="tag">Под заказ</span>`
          : `<span class="tag tag-positive">В наличии</span>`;
        const photoCountTag = photos.length > 1
          ? `<span class="tag tag-photo-count">${photos.length} фото</span>`
          : "";
        const dims = formatDimensions(p);
        const metaParts = [p.category, p.material, dims].filter(Boolean).join(" · ");

        return `
          <article class="product-card" data-open-id="${escapeHtml(p.id)}">
            <div class="product-media">
              <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(p.title)}" loading="lazy" />
              <div class="product-badges">${stockTag}${photoCountTag}</div>
            </div>
            <div class="product-body">
              <div class="product-meta">${escapeHtml(metaParts)}</div>
              <h3 class="product-title">${escapeHtml(p.title)}</h3>
              <p class="product-desc">${escapeHtml(p.description || "")}</p>
              <div class="product-footer">
                <div class="product-price">${formatPrice(p.price)}</div>
                <div class="product-card-actions">
                  <button type="button" class="btn-card-link" data-open-id="${escapeHtml(p.id)}">
                    Подробнее
                  </button>
                  <button type="button" class="btn btn-primary btn-xs" data-order-id="${escapeHtml(p.id)}">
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
      <span class="${product.in_stock === false ? "tag" : "tag tag-positive"}">
        ${product.in_stock === false ? "Под заказ" : "В наличии"}
      </span>
      <span class="tag">${escapeHtml(product.category || "Декор")}</span>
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
        <div style="font-size: 13px; color: var(--paper-text-muted);" class="tabular">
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
        shareBtn.textContent = "Скопировано";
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
          showAlert(alertEl, "success", "Заказ отправлен. Мастер получил уведомление в Telegram и скоро свяжется с вами.");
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
          showAlert(alertEl, "success", "Заявка отправлена в Telegram. Рассчитаем стоимость и ответим вам.");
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
    const text = (cfg.SHOP_NAME || "DISCAD").toUpperCase();

    // Precision 15-row geometric dot-matrix glyphs (uniform 3-dot stroke, exact symmetry)
    const GLYPHS = {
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
        const padY = Math.max(8, h * 0.07);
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

  initBranding();
  initMobileMenu();
  initHeroSnow();
  initHero3D();
  initBrandDots();
  initColorPalettes();
  bindEvents();
  loadCategories();
  loadProducts();
})();
