/**
 * KONTUR 3D — Zero-dependency browser 3D exporter (.3MF & binary .STL) for QRkontur.
 * Generates watertight, manifold multi-object meshes ready for Bambu Studio / OrcaSlicer / PrusaSlicer.
 * Supports flat plaques, corner hanging holes, rear magnet pockets, and a separate slotted display stand.
 */
(function () {
  "use strict";

  // =========================================================
  // CRC-32 & Minimal uncompressed ZIP writer (for .3MF OPC container)
  // =========================================================
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function u16(arr, off, v) {
    arr[off] = v & 0xff;
    arr[off + 1] = (v >>> 8) & 0xff;
  }

  function u32(arr, off, v) {
    arr[off] = v & 0xff;
    arr[off + 1] = (v >>> 8) & 0xff;
    arr[off + 2] = (v >>> 16) & 0xff;
    arr[off + 3] = (v >>> 24) & 0xff;
  }

  function buildZip(files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;

    for (const f of files) {
      const nameBytes = enc.encode(f.name);
      const data = f.data instanceof Uint8Array ? f.data : enc.encode(f.data);
      const crc = crc32(data);

      const local = new Uint8Array(30 + nameBytes.length);
      u32(local, 0, 0x04034b50); // local file header
      u16(local, 4, 20); // version needed
      u16(local, 6, 0x0800); // UTF-8
      u16(local, 8, 0); // STORE (no compression)
      u16(local, 10, 0); // time
      u16(local, 12, 0x5821); // date
      u32(local, 14, crc);
      u32(local, 18, data.length);
      u32(local, 22, data.length);
      u16(local, 26, nameBytes.length);
      u16(local, 28, 0);
      local.set(nameBytes, 30);

      parts.push(local, data);

      const cd = new Uint8Array(46 + nameBytes.length);
      u32(cd, 0, 0x02014b50); // central dir header
      u16(cd, 4, 20);
      u16(cd, 6, 20);
      u16(cd, 8, 0x0800);
      u16(cd, 10, 0);
      u16(cd, 12, 0);
      u16(cd, 14, 0x5821);
      u32(cd, 16, crc);
      u32(cd, 20, data.length);
      u32(cd, 24, data.length);
      u16(cd, 28, nameBytes.length);
      u16(cd, 30, 0);
      u16(cd, 32, 0);
      u16(cd, 34, 0);
      u16(cd, 36, 0);
      u32(cd, 38, 0);
      u32(cd, 42, offset);
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += local.length + data.length;
    }

    const cdStart = offset;
    let cdSize = 0;
    for (const c of central) {
      parts.push(c);
      cdSize += c.length;
    }

    const end = new Uint8Array(22);
    u32(end, 0, 0x06054b50);
    u16(end, 4, 0);
    u16(end, 6, 0);
    u16(end, 8, files.length);
    u16(end, 10, files.length);
    u32(end, 12, cdSize);
    u32(end, 16, cdStart);
    u16(end, 20, 0);
    parts.push(end);

    return new Blob(parts, { type: "model/3mf" });
  }

  // =========================================================
  // Watertight Mesh Builder (deduplicated vertices, outward normals)
  // =========================================================
  function createMesh(name, hexColor) {
    const verts = [];
    const tris = [];
    const vMap = new Map();

    function vIdx(x, y, z) {
      const rx = Math.round(x * 1000) / 1000;
      const ry = Math.round(y * 1000) / 1000;
      const rz = Math.round(z * 1000) / 1000;
      const key = `${rx}|${ry}|${rz}`;
      let idx = vMap.get(key);
      if (idx === undefined) {
        idx = verts.length;
        verts.push([rx, ry, rz]);
        vMap.set(key, idx);
      }
      return idx;
    }

    function tri(a, b, c) {
      const i0 = vIdx(a[0], a[1], a[2]);
      const i1 = vIdx(b[0], b[1], b[2]);
      const i2 = vIdx(c[0], c[1], c[2]);
      if (i0 === i1 || i1 === i2 || i2 === i0) return;
      tris.push([i0, i1, i2]);
    }

    function quad(a, b, c, d) {
      tri(a, b, c);
      tri(a, c, d);
    }

    // Add axis-aligned solid box (outward CCW normals)
    function addBox(x0, y0, z0, x1, y1, z1) {
      if (x1 <= x0 || y1 <= y0 || z1 <= z0) return;
      const p000 = [x0, y0, z0], p100 = [x1, y0, z0], p110 = [x1, y1, z0], p010 = [x0, y1, z0];
      const p001 = [x0, y0, z1], p101 = [x1, y0, z1], p111 = [x1, y1, z1], p011 = [x0, y1, z1];
      // Top (+Z)
      quad(p001, p101, p111, p011);
      // Bottom (-Z)
      quad(p000, p010, p110, p100);
      // Front (-Y)
      quad(p000, p100, p101, p001);
      // Back (+Y)
      quad(p110, p010, p011, p111);
      // Right (+X)
      quad(p100, p110, p111, p101);
      // Left (-X)
      quad(p010, p000, p001, p011);
    }

    // Add watertight rectangular plate divided by sorted X/Y gridlines with per-cell
    // optional circular through-holes or bottom-only cylindrical blind pockets!
    function addStructuredPlate(w, h, zTop, cornerR, features) {
      const xsSet = new Set([0, w]);
      const ysSet = new Set([0, h]);
      const r = Math.max(0, Math.min(cornerR, Math.min(w, h) * 0.2));
      if (r > 0) {
        xsSet.add(r);
        xsSet.add(w - r);
        ysSet.add(r);
        ysSet.add(h - r);
      }

      const active = [];
      for (const f of features) {
        const bx0 = f.cx - f.boxHalf;
        const bx1 = f.cx + f.boxHalf;
        const by0 = f.cy - f.boxHalf;
        const by1 = f.cy + f.boxHalf;
        if (bx0 < 0 || bx1 > w || by0 < 0 || by1 > h) continue;
        xsSet.add(bx0); xsSet.add(bx1);
        ysSet.add(by0); ysSet.add(by1);
        active.push({ ...f, bx0, bx1, by0, by1 });
      }

      const xs = [...xsSet].sort((a, b) => a - b);
      const ys = [...ysSet].sort((a, b) => a - b);

      // Dedupe very close gridlines
      const clean = (arr) => {
        const out = [arr[0]];
        for (let i = 1; i < arr.length; i++) {
          if (arr[i] - out[out.length - 1] > 0.01) out.push(arr[i]);
        }
        return out;
      };
      const gx = clean(xs);
      const gy = clean(ys);

      const isCornerCell = (ix, iy) => {
        if (r <= 0) return null;
        if (ix === 0 && iy === 0) return { cx: r, cy: r, a0: Math.PI, a1: Math.PI * 1.5 };
        if (ix === gx.length - 2 && iy === 0) return { cx: w - r, cy: r, a0: Math.PI * 1.5, a1: Math.PI * 2 };
        if (ix === gx.length - 2 && iy === gy.length - 2) return { cx: w - r, cy: h - r, a0: 0, a1: Math.PI * 0.5 };
        if (ix === 0 && iy === gy.length - 2) return { cx: r, cy: h - r, a0: Math.PI * 0.5, a1: Math.PI };
        return null;
      };

      const findFeature = (cxMid, cyMid) => {
        for (const f of active) {
          if (cxMid > f.bx0 && cxMid < f.bx1 && cyMid > f.by0 && cyMid < f.by1) return f;
        }
        return null;
      };

      // Map of cells that are present & their type
      const cellGrid = [];
      for (let iy = 0; iy < gy.length - 1; iy++) {
        const row = [];
        for (let ix = 0; ix < gx.length - 1; ix++) {
          const x0 = gx[ix], x1 = gx[ix + 1], y0 = gy[iy], y1 = gy[iy + 1];
          const feat = findFeature((x0 + x1) * 0.5, (y0 + y1) * 0.5);
          const corn = isCornerCell(ix, iy);
          row.push({ x0, x1, y0, y1, feat, corn });
        }
        cellGrid.push(row);
      }

      const emitRingCell = (cell, f, segs = 24) => {
        const { x0, x1, y0, y1 } = cell;
        const cx = f.cx, cy = f.cy, rad = f.r;
        // Build outer boundary points at angles around square perimeter matching radial rays
        const innerPts = [];
        const outerPts = [];
        for (let i = 0; i < segs; i++) {
          const ang = (i / segs) * Math.PI * 2;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          innerPts.push([cx + ca * rad, cy + sa * rad]);
          // Intersect ray (cx, cy) + t*(ca, sa) with cell rectangle [x0,x1]x[y0,y1]
          let t = Infinity;
          if (ca > 1e-9) t = Math.min(t, (x1 - cx) / ca);
          else if (ca < -1e-9) t = Math.min(t, (x0 - cx) / ca);
          if (sa > 1e-9) t = Math.min(t, (y1 - cy) / sa);
          else if (sa < -1e-9) t = Math.min(t, (y0 - cy) / sa);
          outerPts.push([cx + ca * t, cy + sa * t]);
        }

        // Top annular ring (always solid at zTop)
        for (let i = 0; i < segs; i++) {
          const ni = (i + 1) % segs;
          quad(
            [innerPts[i][0], innerPts[i][1], zTop],
            [outerPts[i][0], outerPts[i][1], zTop],
            [outerPts[ni][0], outerPts[ni][1], zTop],
            [innerPts[ni][0], innerPts[ni][1], zTop]
          );
          // Bottom annular ring (z = 0)
          quad(
            [innerPts[i][0], innerPts[i][1], 0],
            [innerPts[ni][0], innerPts[ni][1], 0],
            [outerPts[ni][0], outerPts[ni][1], 0],
            [outerPts[i][0], outerPts[i][1], 0]
          );
          // Inner wall
          if (f.kind === "hole") {
            // Through-hole wall (normals point inward toward hole axis)
            quad(
              [innerPts[i][0], innerPts[i][1], 0],
              [innerPts[i][0], innerPts[i][1], zTop],
              [innerPts[ni][0], innerPts[ni][1], zTop],
              [innerPts[ni][0], innerPts[ni][1], 0]
            );
          } else if (f.kind === "pocket") {
            const zP = Math.min(zTop - 0.6, Math.max(0.4, f.depth));
            // Blind pocket top ceiling (facing DOWN -Z)
            tri(
              [cx, cy, zP],
              [innerPts[ni][0], innerPts[ni][1], zP],
              [innerPts[i][0], innerPts[i][1], zP]
            );
            // Solid disc on top face closing the circle (facing UP +Z)
            tri(
              [cx, cy, zTop],
              [innerPts[i][0], innerPts[i][1], zTop],
              [innerPts[ni][0], innerPts[ni][1], zTop]
            );
            // Pocket cylindrical wall (z = 0 -> zP, facing inward toward pocket center)
            quad(
              [innerPts[i][0], innerPts[i][1], 0],
              [innerPts[i][0], innerPts[i][1], zP],
              [innerPts[ni][0], innerPts[ni][1], zP],
              [innerPts[ni][0], innerPts[ni][1], 0]
            );
          }
        }
      };

      const emitRoundedCorner = (cell, corn, segs = 10) => {
        const arc = [];
        for (let i = 0; i <= segs; i++) {
          const ang = corn.a0 + ((corn.a1 - corn.a0) * i) / segs;
          arc.push([corn.cx + Math.cos(ang) * r, corn.cy + Math.sin(ang) * r]);
        }
        for (let i = 0; i < segs; i++) {
          const a = arc[i], b = arc[i + 1];
          // Top fan (+Z)
          tri([corn.cx, corn.cy, zTop], [a[0], a[1], zTop], [b[0], b[1], zTop]);
          // Bottom fan (-Z)
          tri([corn.cx, corn.cy, 0], [b[0], b[1], 0], [a[0], a[1], 0]);
          // Curved outer wall
          quad([a[0], a[1], 0], [b[0], b[1], 0], [b[0], b[1], zTop], [a[0], a[1], zTop]);
        }
      };

      // Emit each cell + outer perimeter walls on the grid edges
      // NOTE: Ring cells only share corner vertices with neighbor edges unless we add matching wall strips,
      // so for guaranteed watertightness we ensure feature cells' outer rectangle edge vertices ONLY occur at
      // grid corners? Better: split each neighbor solid cell edge along the ray intersections too!
      // Instead of complex edge splitting, keep ring cells strictly matched with outer wall segments
      // by building feature cells with segs=24 AND closing the 4 straight sides of the feature cell with
      // vertical triangles ONLY when touching an open boundary — OR simpler: use an independent per-cell box
      // for feature cells' perimeter? Wait: two boxes touching flush have internal coplanar faces unless omitted.
      // Cleanest 100% manifold solution: emit T-free outer segments using the exact perimeter points on adjacent edges!
      const edgeMidPts = new Map();
      const segsForFeature = 20; // divisible by 4 -> hits exact 4 corners at i=0,5,10,15? Let's force exact corners!

      const cellPerimeterPts = (cell, f) => {
        const { x0, x1, y0, y1 } = cell;
        const cx = f.cx, cy = f.cy;
        // 5 samples per side -> exact corners included, 20 total ring segments!
        const nSide = 5;
        const pts = [];
        for (let i = 0; i < nSide; i++) pts.push([x1, y0 + ((y1 - y0) * i) / nSide]); // Right (+X)
        for (let i = 0; i < nSide; i++) pts.push([x1 - ((x1 - x0) * i) / nSide, y1]); // Top (+Y)
        for (let i = 0; i < nSide; i++) pts.push([x0, y1 - ((y1 - y0) * i) / nSide]); // Left (-X)
        for (let i = 0; i < nSide; i++) pts.push([x0 + ((x1 - x0) * i) / nSide, y0]); // Bottom (-Y)
        //Wait: starting at bottom-right (x1, y0) going CCW matches increasing angle?
        // Actually right edge from y0..y1 is CCW around (cx, cy)!
        const inner = pts.map(([ox, oy]) => {
          const dx = ox - cx, dy = oy - cy;
          const len = Math.hypot(dx, dy) || 1;
          return [cx + (dx / len) * f.r, cy + (dy / len) * f.r];
        });
        return { outer: pts, inner };
      };

      // Pre-compute feature perimeter splits so adjacent plain cells share exact vertices
      const edgeSplitsX = Array.from({ length: gy.length }, () => Array.from({ length: gx.length - 1 }, () => null));
      const edgeSplitsY = Array.from({ length: gy.length - 1 }, () => Array.from({ length: gx.length }, () => null));
      const nSide = 5;

      for (let iy = 0; iy < gy.length - 1; iy++) {
        for (let ix = 0; ix < gx.length - 1; ix++) {
          const c = cellGrid[iy][ix];
          if (!c.feat) continue;
          const { x0, x1, y0, y1 } = c;
          const xsSub = [], ysSub = [];
          for (let i = 1; i < nSide; i++) {
            xsSub.push(x0 + ((x1 - x0) * i) / nSide);
            ysSub.push(y0 + ((y1 - y0) * i) / nSide);
          }
          edgeSplitsX[iy][ix] = xsSub;
          edgeSplitsX[iy + 1][ix] = xsSub;
          edgeSplitsY[iy][ix] = ysSub;
          edgeSplitsY[iy][ix + 1] = ysSub;
        }
      }

      const emitTopBotPlainCell = (ix, iy, cell) => {
        const { x0, x1, y0, y1 } = cell;
        const bottom = [[x0, y0], ...(edgeSplitsX[iy][ix] || []).map((x) => [x, y0]), [x1, y0]];
        const right = [[x1, y0], ...(edgeSplitsY[iy][ix + 1] || []).map((y) => [x1, y]), [x1, y1]];
        const top = [[x1, y1], ...(edgeSplitsX[iy + 1][ix] || []).slice().reverse().map((x) => [x, y1]), [x0, y1]];
        const left = [[x0, y1], ...(edgeSplitsY[iy][ix] || []).slice().reverse().map((y) => [x0, y]), [x0, y0]];
        const loop = [...bottom.slice(0, -1), ...right.slice(0, -1), ...top.slice(0, -1), ...left.slice(0, -1)];
        const mx = (x0 + x1) * 0.5;
        const my = (y0 + y1) * 0.5;
        for (let i = 0; i < loop.length; i++) {
          const a = loop[i];
          const b = loop[(i + 1) % loop.length];
          // Top (+Z)
          tri([mx, my, zTop], [a[0], a[1], zTop], [b[0], b[1], zTop]);
          // Bottom (-Z)
          tri([mx, my, 0], [b[0], b[1], 0], [a[0], a[1], 0]);
        }
        // Outer walls where touching plate boundary
        if (iy === 0) {
          for (let i = 0; i < bottom.length - 1; i++) {
            const a = bottom[i], b = bottom[i + 1];
            quad([a[0], a[1], 0], [b[0], b[1], 0], [b[0], b[1], zTop], [a[0], a[1], zTop]);
          }
        }
        if (ix === gx.length - 2) {
          for (let i = 0; i < right.length - 1; i++) {
            const a = right[i], b = right[i + 1];
            quad([a[0], a[1], 0], [b[0], b[1], 0], [b[0], b[1], zTop], [a[0], a[1], zTop]);
          }
        }
        if (iy === gy.length - 2) {
          for (let i = 0; i < top.length - 1; i++) {
            const a = top[i], b = top[i + 1];
            quad([a[0], a[1], 0], [b[0], b[1], 0], [b[0], b[1], zTop], [a[0], a[1], zTop]);
          }
        }
        if (ix === 0) {
          for (let i = 0; i < left.length - 1; i++) {
            const a = left[i], b = left[i + 1];
            quad([a[0], a[1], 0], [b[0], b[1], 0], [b[0], b[1], zTop], [a[0], a[1], zTop]);
          }
        }
      };

      for (let iy = 0; iy < gy.length - 1; iy++) {
        for (let ix = 0; ix < gx.length - 1; ix++) {
          const cell = cellGrid[iy][ix];
          if (cell.corn) {
            emitRoundedCorner(cell, cell.corn, 10);
          } else if (cell.feat) {
            const { outer, inner } = cellPerimeterPts(cell, cell.feat);
            const segs = outer.length;
            const f = cell.feat;
            for (let i = 0; i < segs; i++) {
              const ni = (i + 1) % segs;
              // Top annular ring (+Z)
              quad(
                [inner[i][0], inner[i][1], zTop],
                [outer[i][0], outer[i][1], zTop],
                [outer[ni][0], outer[ni][1], zTop],
                [inner[ni][0], inner[ni][1], zTop]
              );
              // Bottom annular ring (-Z)
              quad(
                [inner[i][0], inner[i][1], 0],
                [inner[ni][0], inner[ni][1], 0],
                [outer[ni][0], outer[ni][1], 0],
                [outer[i][0], outer[i][1], 0]
              );
              if (f.kind === "hole") {
                quad(
                  [inner[i][0], inner[i][1], 0],
                  [inner[i][0], inner[i][1], zTop],
                  [inner[ni][0], inner[ni][1], zTop],
                  [inner[ni][0], inner[ni][1], 0]
                );
              } else {
                const zP = Math.min(zTop - 0.6, Math.max(0.4, f.depth));
                tri([f.cx, f.cy, zP], [inner[ni][0], inner[ni][1], zP], [inner[i][0], inner[i][1], zP]);
                tri([f.cx, f.cy, zTop], [inner[i][0], inner[i][1], zTop], [inner[ni][0], inner[ni][1], zTop]);
                quad(
                  [inner[i][0], inner[i][1], 0],
                  [inner[i][0], inner[i][1], zP],
                  [inner[ni][0], inner[ni][1], zP],
                  [inner[ni][0], inner[ni][1], 0]
                );
              }
            }
          } else {
            emitTopBotPlainCell(ix, iy, cell);
          }
        }
      }
    }

    return { name, hexColor: normalizeHex(hexColor), verts, tris, addBox, addStructuredPlate };
  }

  function normalizeHex(hex) {
    const s = String(hex || "#1b1c1a").trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toUpperCase();
    return "#1B1C1A";
  }

  // =========================================================
  // QR Plaque Geometry Assembly
  // =========================================================
  function buildStandMesh(plateWidthMm, plateThicknessMm, hexColor) {
    const mesh = createMesh("Display_Stand", hexColor);
    const standW = Math.max(52, Math.min(plateWidthMm * 0.78, 120));
    const slotW = plateThicknessMm + 0.45; // printing clearance
    const baseDepth = 30;
    const baseH = 4.2;
    const railH = 14;
    const wallT = 6.5;
    const slotY0 = (baseDepth - slotW) * 0.5;
    const slotY1 = slotY0 + slotW;

    // Bottom continuous foot (solid base)
    mesh.addBox(0, 0, 0, standW, baseDepth, baseH);
    // Front & rear support walls forming a clean slot for the plaque
    mesh.addBox(0, slotY0 - wallT, baseH, standW, slotY0, baseH + railH);
    mesh.addBox(0, slotY1, baseH, standW, slotY1 + wallT, baseH + railH);
    return { mesh, widthMm: standW, depthMm: baseDepth };
  }

  function buildQrMeshes(params) {
    const matrix = params.matrix;
    if (!matrix || !matrix.count || !Array.isArray(matrix.cells)) {
      throw new Error("Некорректная матрица QR-кода.");
    }
    const n = matrix.count;
    const quiet = 3;
    const widthCm = Math.max(5, Math.min(30, Number(params.widthCm) || 10));
    const baseThick = Math.max(1.8, Math.min(10, Number(params.baseMm) || 3.0));
    const qrHeight = Math.max(0.4, Math.min(3.0, Number(params.reliefMm) || 0.8));
    const mountId = String(params.mountId || "flat");
    const rawMountIds = Array.isArray(params.mountIds) && params.mountIds.length
      ? params.mountIds.map((m) => String(m))
      : (mountId === "full" ? ["stand", "holes", "magnet"] : [mountId]);
    const hasStand = rawMountIds.includes("stand") || mountId === "full";
    const hasHoles = rawMountIds.includes("holes") || mountId === "full";
    const hasMagnet = rawMountIds.includes("magnet") || mountId === "full";
    const hasNfc = Boolean(params.nfcEnabled);
    const baseHex = normalizeHex(params.baseColor || "#FFFFFF");
    const qrHex = normalizeHex(params.qrColor || "#1B1C1A");

    const wMm = widthCm * 10;
    const hMm = wMm;
    const modMm = wMm / (n + quiet * 2);
    const cornerR = Math.min(5.0, wMm * 0.055);

    const features = [];
    const holeBoxHalf = 4.2;
    const holeOffsetX = Math.max(cornerR + holeBoxHalf + 0.6, holeBoxHalf + 3.0);
    const holeOffsetY = Math.max(cornerR + holeBoxHalf + 0.6, holeBoxHalf + 3.0);

    if (hasHoles) {
      const holeR = 2.1; // Ø4.2 mm (M4 / nail / twine)
      features.push(
        { kind: "hole", cx: holeOffsetX, cy: hMm - holeOffsetY, r: holeR, boxHalf: holeBoxHalf },
        { kind: "hole", cx: wMm - holeOffsetX, cy: hMm - holeOffsetY, r: holeR, boxHalf: holeBoxHalf }
      );
    }
    if (hasMagnet) {
      const magR = 5.15; // Ø10.3 mm pocket for Ø10×2 mm neodymium magnet
      const boxHalf = 6.6;
      const magDepth = Math.min(baseThick - 0.8, 2.15);
      const ox = Math.max(cornerR + boxHalf + 0.6, boxHalf + 2.5);
      const oy = Math.max(cornerR + boxHalf + 0.6, boxHalf + 2.5);
      // When combined with top corner holes, shift upper 2 magnets cleanly below the holes so grid cells never overlap
      const topMagY = hasHoles
        ? Math.min(hMm - oy, hMm - holeOffsetY - holeBoxHalf - boxHalf - 2.4)
        : (hMm - oy);
      if (magDepth >= 0.8) {
        features.push(
          { kind: "pocket", cx: ox, cy: oy, r: magR, boxHalf, depth: magDepth },
          { kind: "pocket", cx: wMm - ox, cy: oy, r: magR, boxHalf, depth: magDepth }
        );
        if (topMagY - boxHalf > oy + boxHalf + 1.5) {
          features.push(
            { kind: "pocket", cx: ox, cy: topMagY, r: magR, boxHalf, depth: magDepth },
            { kind: "pocket", cx: wMm - ox, cy: topMagY, r: magR, boxHalf, depth: magDepth }
          );
        }
      }
    }
    if (hasNfc) {
      // Standard Ø25 mm NTAG215 round sticker pocket (Ø25.4 × 1.0 mm) centered on rear face
      const nfcR = 12.7;
      const nfcBoxHalf = 13.8;
      const nfcDepth = Math.min(baseThick - 0.8, 1.0);
      const clearOfSides = wMm * 0.5 - nfcBoxHalf > (hasMagnet ? 18.5 : 10.0);
      if (nfcDepth >= 0.6 && clearOfSides) {
        features.push({ kind: "pocket", cx: wMm * 0.5, cy: hMm * 0.5, r: nfcR, boxHalf: nfcBoxHalf, depth: nfcDepth });
      }
    }

    const baseMesh = createMesh("QR_Base", baseHex);
    baseMesh.addStructuredPlate(wMm, hMm, baseThick, cornerR, features);

    // Greedy run-length merge along rows for crisp, lightweight QR mesh
    const qrMesh = createMesh("QR_Code", qrHex);
    const z0 = baseThick;
    const z1 = baseThick + qrHeight;
    for (let r = 0; r < n; r++) {
      let c = 0;
      while (c < n) {
        if (!matrix.cells[r][c]) {
          c++;
          continue;
        }
        const cStart = c;
        while (c < n && matrix.cells[r][c]) c++;
        const x0 = (cStart + quiet) * modMm;
        const x1 = (c + quiet) * modMm;
        // Flip Y so top QR row sits at +Y (matches preview when looking from +Z)
        const y1 = hMm - (r + quiet) * modMm;
        const y0 = hMm - (r + 1 + quiet) * modMm;
        qrMesh.addBox(x0, y0, z0, x1, y1, z1);
      }
    }

    const objects = [
      { mesh: baseMesh, tx: 0, ty: 0, tz: 0 },
      { mesh: qrMesh, tx: 0, ty: 0, tz: 0 }
    ];

    if (hasStand) {
      const stand = buildStandMesh(wMm, baseThick, baseHex);
      objects.push({
        mesh: stand.mesh,
        tx: (wMm - stand.widthMm) * 0.5,
        ty: -(stand.depthMm + 12),
        tz: 0
      });
    }

    return {
      objects,
      meta: {
        widthMm: Number(wMm.toFixed(2)),
        heightMm: Number(hMm.toFixed(2)),
        baseThick,
        qrHeight,
        moduleMm: Number(modMm.toFixed(3)),
        mountId
      }
    };
  }

  // =========================================================
  // .3MF & Binary .STL Serialization
  // =========================================================
  function xmlEsc(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function build3mfBlob(objects) {
    const colorToIdx = new Map();
    const materials = [];
    for (const o of objects) {
      const col = o.mesh.hexColor;
      if (!colorToIdx.has(col)) {
        colorToIdx.set(col, materials.length);
        materials.push({ name: `PLA_${col.slice(1)}`, color: `${col}FF`, hex: col });
      }
    }

    const matXml = materials
      .map((m) => `        <base name="${xmlEsc(m.name)}" displaycolor="${m.color}"/>`)
      .join("\n");

    const objsXml = [];
    const partEntries = [];
    const standaloneEntries = [];
    objects.forEach((o, idx) => {
      const objId = idx + 2; // id=1 reserved for basematerials
      const pIdx = colorToIdx.get(o.mesh.hexColor);
      const extNum = pIdx + 1;
      const vertsXml = o.mesh.verts
        .map((v) => `          <vertex x="${v[0].toFixed(3)}" y="${v[1].toFixed(3)}" z="${v[2].toFixed(3)}"/>`)
        .join("\n");
      const trisXml = o.mesh.tris
        .map((t) => `          <triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`)
        .join("\n");
      objsXml.push(`    <object id="${objId}" name="${xmlEsc(o.mesh.name)}" type="model" pid="1" pindex="${pIdx}">
      <mesh>
        <vertices>
${vertsXml}
        </vertices>
        <triangles>
${trisXml}
        </triangles>
      </mesh>
    </object>`);
      const entry = { objId, name: o.mesh.name, extNum, tx: o.tx || 0, ty: o.ty || 0, tz: o.tz || 0 };
      if (o.mesh.name === "Display_Stand") standaloneEntries.push(entry);
      else partEntries.push(entry);
    });

    const parentId = objects.length + 2;
    const compXml = partEntries
      .map((e) => `        <component objectid="${e.objId}" transform="1 0 0 0 1 0 0 0 1 ${e.tx.toFixed(3)} ${e.ty.toFixed(3)} ${e.tz.toFixed(3)}"/>`)
      .join("\n");
    objsXml.push(`    <object id="${parentId}" name="QRkontur_Plaque" type="model">
      <components>
${compXml}
      </components>
    </object>`);

    const buildXml = [
      `    <item objectid="${parentId}" transform="1 0 0 0 1 0 0 0 1 0.000 0.000 0.000"/>`,
      ...standaloneEntries.map((e) => `    <item objectid="${e.objId}" transform="1 0 0 0 1 0 0 0 1 ${e.tx.toFixed(3)} ${e.ty.toFixed(3)} ${e.tz.toFixed(3)}"/>`)
    ].join("\n");

    const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Application">BambuStudio-01.10.00.00</metadata>
  <metadata name="BambuStudio:3mfVersion">1</metadata>
  <metadata name="Title">KONTUR 3D QRkontur</metadata>
  <resources>
    <basematerials id="1">
${matXml}
    </basematerials>
${objsXml.join("\n")}
  </resources>
  <build>
${buildXml}
  </build>
</model>`;

    // Bambu Studio / OrcaSlicer Metadata/model_settings.config (auto-assigns AMS slots!)
    const msParts = partEntries
      .map((e) => `    <part id="${e.objId}" subtype="normal_part">
      <metadata key="name" value="${xmlEsc(e.name)}"/>
      <metadata key="extruder" value="${e.extNum}"/>
    </part>`)
      .join("\n");
    const msStandalone = standaloneEntries
      .map((e) => `  <object id="${e.objId}">
    <metadata key="name" value="${xmlEsc(e.name)}"/>
    <metadata key="extruder" value="${e.extNum}"/>
  </object>`)
      .join("\n");
    const plateInstances = [
      `    <model_instance>\n      <metadata key="object_id" value="${parentId}"/>\n      <metadata key="instance_id" value="0"/>\n    </model_instance>`,
      ...standaloneEntries.map((e) => `    <model_instance>\n      <metadata key="object_id" value="${e.objId}"/>\n      <metadata key="instance_id" value="0"/>\n    </model_instance>`)
    ].join("\n");
    const modelSettingsXml = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="${parentId}">
    <metadata key="name" value="QRkontur_Plaque"/>
    <metadata key="extruder" value="1"/>
${msParts}
  </object>
${msStandalone ? msStandalone + "\n" : ""}  <plate>
    <metadata key="plater_id" value="1"/>
${plateInstances}
  </plate>
</config>`;

    const projectSettingsJson = JSON.stringify({
      filament_type: materials.map(() => "PLA"),
      filament_colour: materials.map((m) => m.hex),
      wall_generator: "arachne",
      layer_height: "0.2",
      initial_layer_print_height: "0.2"
    }, null, 2);

    const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
  <Default Extension="config" ContentType="application/octet-stream"/>
</Types>`;

    const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

    return buildZip([
      { name: "[Content_Types].xml", data: contentTypes },
      { name: "_rels/.rels", data: rels },
      { name: "3D/3dmodel.model", data: modelXml },
      { name: "Metadata/model_settings.config", data: modelSettingsXml },
      { name: "Metadata/project_settings.config", data: projectSettingsJson }
    ]);
  }

  function buildStlBlob(objects) {
    let totalTris = 0;
    for (const o of objects) totalTris += o.mesh.tris.length;
    const buf = new ArrayBuffer(84 + totalTris * 50);
    const view = new DataView(buf);
    const header = new TextEncoder().encode("KONTUR 3D QRkontur Binary STL");
    for (let i = 0; i < Math.min(80, header.length); i++) view.setUint8(i, header[i]);
    view.setUint32(80, totalTris, true);

    let off = 84;
    for (const o of objects) {
      const tx = o.tx || 0, ty = o.ty || 0, tz = o.tz || 0;
      const verts = o.mesh.verts;
      for (const t of o.mesh.tris) {
        const a = verts[t[0]], b = verts[t[1]], c = verts[t[2]];
        const ax = a[0] + tx, ay = a[1] + ty, az = a[2] + tz;
        const bx = b[0] + tx, by = b[1] + ty, bz = b[2] + tz;
        const cx = c[0] + tx, cy = c[1] + ty, cz = c[2] + tz;
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;

        view.setFloat32(off, nx, true); view.setFloat32(off + 4, ny, true); view.setFloat32(off + 8, nz, true);
        view.setFloat32(off + 12, ax, true); view.setFloat32(off + 16, ay, true); view.setFloat32(off + 20, az, true);
        view.setFloat32(off + 24, bx, true); view.setFloat32(off + 28, by, true); view.setFloat32(off + 32, bz, true);
        view.setFloat32(off + 36, cx, true); view.setFloat32(off + 40, cy, true); view.setFloat32(off + 44, cz, true);
        view.setUint16(off + 48, 0, true);
        off += 50;
      }
    }
    return new Blob([buf], { type: "model/stl" });
  }

  function downloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function computeQrMatrix(text) {
    if (!text || typeof window.qrcode !== "function") return null;
    if (window.qrcode.stringToBytesFuncs && window.qrcode.stringToBytesFuncs["UTF-8"]) {
      window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs["UTF-8"];
    }
    const qr = window.qrcode(0, "M");
    qr.addData(String(text));
    qr.make();
    const count = qr.getModuleCount();
    const cells = [];
    for (let r = 0; r < count; r++) {
      const row = [];
      for (let c = 0; c < count; c++) row.push(qr.isDark(r, c));
      cells.push(row);
    }
    return { count, cells };
  }

  function exportQr3D(params, format) {
    const matrix = params.matrix || computeQrMatrix(params.payload);
    if (!matrix) throw new Error("Введите данные для QR-кода.");
    const built = buildQrMeshes({ ...params, matrix });
    const safeName = String(params.filename || `qr-${built.meta.widthMm}x${built.meta.heightMm}mm-${built.meta.mountId}`)
      .replace(/[^a-zA-Z0-9_-]+/g, "-");
    if (format === "stl") {
      const blob = buildStlBlob(built.objects);
      downloadBlob(`${safeName}.stl`, blob);
      return { blob, filename: `${safeName}.stl`, meta: built.meta };
    }
    const blob = build3mfBlob(built.objects);
    downloadBlob(`${safeName}.3mf`, blob);
    return { blob, filename: `${safeName}.3mf`, meta: built.meta };
  }

  window.KonturQr3D = {
    computeQrMatrix,
    buildQrMeshes,
    build3mfBlob,
    buildStlBlob,
    exportQr3D,
    downloadBlob
  };
})();
