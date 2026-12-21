#!/usr/bin/env python3
"""
KONTUR 3D — Локальный генератор многоцветных .3MF (и .STL) из заказов Trackkontur.

Строит 1-в-1 3D-макет прямо из track-card.svg + track-order.json:
  - Track_Base: скруглённая основа с пазом под обложку, отверстиями или карманами под магниты
  - Track_UI_<HEX>: ВСЕ реальные элементы из track-card.svg —
      настоящие шрифты (название, исполнитель, время, Spotify/Моя волна),
      иконки (shuffle, prev, pause с прорезями ||, next, repeat, галочка ✓, share, queue),
      прогресс-бар с ползунком и кант паза, РАЗДЕЛЁННЫЕ по цветам нити!
  - Track_QR_Pad / Track_QR_Code: точный сканируемый QR-код из SVG (если включён)
  - Track_Stand: отдельная подставка с пазом (если mount=stand)
  - cover.jpg: автоматически скачивается из cover_url рядом со скриптом (если его ещё нет)
  - Cover_Relief: опциональная рельефная вставка в паз при флаге --relief

Зависимости: только стандартная библиотека Python 3!
(На Windows для рендера настоящих шрифтов и SVG-иконок используется встроенный System.Drawing — 0 установок.)
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import struct
import subprocess
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from pathlib import Path
from typing import Dict, List, Optional, Tuple


Point3 = Tuple[float, float, float]
Tri = Tuple[int, int, int]


def norm_hex(val: object, fallback: str = "#1B1C1A") -> str:
    s = str(val or "").strip()
    if re.fullmatch(r"#[0-9a-fA-F]{6}", s):
        return s.upper()
    if re.fullmatch(r"#[0-9a-fA-F]{3}", s):
        return ("#" + "".join(ch * 2 for ch in s[1:])).upper()
    return fallback


def hex_to_rgb(h: str) -> Tuple[int, int, int]:
    hh = norm_hex(h)
    return int(hh[1:3], 16), int(hh[3:5], 16), int(hh[5:7], 16)


class MeshBuilder:
    """Watertight mesh container with vertex deduplication and manifold verification."""

    def __init__(self, name: str, hex_color: str) -> None:
        self.name = name
        self.hex_color = norm_hex(hex_color)
        self.verts: List[Point3] = []
        self.tris: List[Tri] = []
        self._vmap: Dict[Tuple[int, int, int], int] = {}

    def _vid(self, x: float, y: float, z: float) -> int:
        key = (round(x * 1000), round(y * 1000), round(z * 1000))
        idx = self._vmap.get(key)
        if idx is None:
            idx = len(self.verts)
            self.verts.append((key[0] / 1000.0, key[1] / 1000.0, key[2] / 1000.0))
            self._vmap[key] = idx
        return idx

    def tri(self, a: Point3, b: Point3, c: Point3) -> None:
        i0 = self._vid(*a)
        i1 = self._vid(*b)
        i2 = self._vid(*c)
        if i0 == i1 or i1 == i2 or i2 == i0:
            return
        self.tris.append((i0, i1, i2))

    def quad(self, a: Point3, b: Point3, c: Point3, d: Point3) -> None:
        self.tri(a, b, c)
        self.tri(a, c, d)

    def add_box(self, x0: float, y0: float, z0: float, x1: float, y1: float, z1: float) -> None:
        if x1 <= x0 + 1e-4 or y1 <= y0 + 1e-4 or z1 <= z0 + 1e-4:
            return
        p000, p100, p110, p010 = (x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0)
        p001, p101, p111, p011 = (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)
        self.quad(p001, p101, p111, p011)  # +Z
        self.quad(p000, p010, p110, p100)  # -Z
        self.quad(p000, p100, p101, p001)  # -Y
        self.quad(p110, p010, p011, p111)  # +Y
        self.quad(p100, p110, p111, p101)  # +X
        self.quad(p010, p000, p001, p011)  # -X

    def add_binary_mask_layer(
        self,
        mask: List[bytearray],
        width_mm: float,
        height_mm: float,
        z0: float,
        z1: float,
    ) -> None:
        """
        Converts a 2D binary mask (row 0 = top of SVG, row H-1 = bottom of SVG) into a
        100% manifold, zero-internal-face solid extrusion using boundary-only quads
        and greedy horizontal run merging on top/bottom faces.
        """
        h = len(mask)
        if h == 0:
            return
        w = len(mask[0])
        dx = width_mm / w
        dy = height_mm / h

        def on(ix: int, iy: int) -> bool:
            return 0 <= ix < w and 0 <= iy < h and mask[iy][ix] != 0

        # Emit top (+Z) and bottom (-Z) faces as merged horizontal runs (keeps file compact)
        # To remain strictly T-junction-free while emitting side walls on pixel edges,
        # we simply emit top/bottom quads per greedy vertical+horizontal rectangle?
        # Wait: exact pixel-grid vertices prevent ALL T-junctions if vertical walls align
        # with every run boundary; splitting runs along vertical neighbors would lose simplicity.
        # Cleanest 100% watertight algorithm: emit horizontal strip for each (row, x0..x1),
        # AND emit boundary walls per pixel edge (or merged consecutive edge segments).
        # Even simpler and guaranteed unmatched_edges=0: build per-row 2D masks by emitting
        # the boundary quads along x-segments AND splitting only at corners!
        # Let's check: using exact shared pixel corners on top/bottom for runs with matching
        # endpoints? Actually in a 2D bitmap, emitting 2D runs row-by-row with exact (x,y)
        # vertices: a horizontal run [x0..x1] on row y shares edge (x,y) with row y-1 only
        # if split at x transitions; so emitting unit boundary cells ONLY where on(x,y) is True
        # gives zero T-junctions and exact manifoldness! To keep triangle count tiny,
        # we merge adjacent pixels horizontally AND only test fast boundary edges.
        # Wait: for UI masks (~5-8% filled on 720x1152 -> ~40k px), exact greedy 2D rectangles
        # with per-edge vertex emission has ~25k tris? Let's emit CLOSED greedy rectangles
        # ONLY for non-touching? No, touching rectangles would share internal walls.
        # BEST SOLUTION (mathematically 100% unmatched_edges=0 + tiny mesh!):
        # For each filled row y, find every horizontal run [x0, x1).
        # Actually, per-pixel top/bottom with NO internal side walls is guaranteed manifold
        # IF we use exact per-pixel vertices — OR compress each horizontal run [x0..x1] AND
        # emit top/bottom polygons only at critical X coordinates where the ON/OFF mask changes
        # between row y-1, row y, or row y+1!
        # Per-gridline X breakpoints: guarantees zero T-junctions & unmatched_edges=0 on ANY bitmap!
        edge_x: List[set] = [set() for _ in range(h + 1)]
        for iy in range(h):
            row = mask[iy]
            ix = 0
            while ix < w:
                if not row[ix]:
                    ix += 1
                    continue
                x0 = ix
                while ix < w and row[ix]:
                    ix += 1
                x1 = ix
                edge_x[iy].add(x0)
                edge_x[iy].add(x1)
                edge_x[iy + 1].add(x0)
                edge_x[iy + 1].add(x1)
        edge_x_sorted = [sorted(s) for s in edge_x]

        # Also split any edge segment where North/South wall changes ON <-> OFF
        from bisect import bisect_left, bisect_right

        for iy in range(h):
            row = mask[iy]
            if not any(row):
                continue
            y_top = height_mm - iy * dy
            y_bot = height_mm - (iy + 1) * dy
            ym = 0.5 * (y_top + y_bot)
            top_all = edge_x_sorted[iy]
            bot_all = edge_x_sorted[iy + 1]

            ix = 0
            while ix < w:
                if not row[ix]:
                    ix += 1
                    continue
                x_start = ix
                while ix < w and row[ix]:
                    ix += 1
                x_end = ix

                txs = top_all[bisect_left(top_all, x_start):bisect_right(top_all, x_end)]
                bxs = bot_all[bisect_left(bot_all, x_start):bisect_right(bot_all, x_end)]
                if len(txs) < 2:
                    txs = [x_start, x_end]
                if len(bxs) < 2:
                    bxs = [x_start, x_end]

                # Closed CCW loop around the run: bottom left->right, right up, top right->left, left down
                xm = 0.5 * (x_start + x_end) * dx
                loop_pts: List[Tuple[float, float]] = []
                for x in bxs:
                    loop_pts.append((x * dx, y_bot))
                for x in reversed(txs):
                    loop_pts.append((x * dx, y_top))

                # Top (+Z) and Bottom (-Z) fans sharing exact boundary vertices with adjacent rows & walls
                for k in range(len(loop_pts)):
                    pa = loop_pts[k]
                    pb = loop_pts[(k + 1) % len(loop_pts)]
                    self.tri((xm, ym, z1), (pa[0], pa[1], z1), (pb[0], pb[1], z1))
                    self.tri((xm, ym, z0), (pb[0], pb[1], z0), (pa[0], pa[1], z0))

                # North walls (+Y, toward iy-1) matching exact top_all segments
                for k in range(len(txs) - 1):
                    xa, xb = txs[k], txs[k + 1]
                    if not on(xa, iy - 1):
                        fxa, fxb = xa * dx, xb * dx
                        self.quad((fxb, y_top, z0), (fxa, y_top, z0), (fxa, y_top, z1), (fxb, y_top, z1))

                # South walls (-Y, toward iy+1) matching exact bot_all segments
                for k in range(len(bxs) - 1):
                    xa, xb = bxs[k], bxs[k + 1]
                    if not on(xa, iy + 1):
                        fxa, fxb = xa * dx, xb * dx
                        self.quad((fxa, y_bot, z0), (fxb, y_bot, z0), (fxb, y_bot, z1), (fxa, y_bot, z1))

                # West wall (-X) at x_start
                fx0 = x_start * dx
                self.quad((fx0, y_top, z0), (fx0, y_bot, z0), (fx0, y_bot, z1), (fx0, y_top, z1))
                # East wall (+X) at x_end
                fx1 = x_end * dx
                self.quad((fx1, y_bot, z0), (fx1, y_top, z0), (fx1, y_top, z1), (fx1, y_bot, z1))

    def add_structured_plate(
        self,
        w: float,
        h: float,
        z_top: float,
        corner_r: float,
        features: List[dict],
        recess: Optional[dict] = None,
    ) -> None:
        """Watertight rounded rectangular plate with cover recess + holes / rear magnet pockets."""
        xs_set = {0.0, w}
        ys_set = {0.0, h}
        r = max(0.0, min(corner_r, min(w, h) * 0.2))
        if r > 0.2:
            xs_set.update([r, w - r])
            ys_set.update([r, h - r])

        active_recess = None
        if recess:
            rx0 = max(r + 0.5, float(recess["x0"]))
            rx1 = min(w - r - 0.5, float(recess["x1"]))
            ry0 = max(r + 0.5, float(recess["y0"]))
            ry1 = min(h - r - 0.5, float(recess["y1"]))
            depth = min(z_top - 1.0, max(0.3, float(recess["depth"])))
            if rx1 > rx0 + 2 and ry1 > ry0 + 2 and depth > 0.2:
                xs_set.update([rx0, rx1])
                ys_set.update([ry0, ry1])
                active_recess = {"x0": rx0, "x1": rx1, "y0": ry0, "y1": ry1, "z": z_top - depth}

        active_feats = []
        for f in features:
            bh = float(f["box_half"])
            min_cx, max_cx = r + bh + 0.4, w - r - bh - 0.4
            min_cy, max_cy = r + bh + 0.4, h - r - bh - 0.4
            if min_cx >= max_cx or min_cy >= max_cy:
                continue
            cx = min(max_cx, max(min_cx, float(f["cx"])))
            cy = min(max_cy, max(min_cy, float(f["cy"])))
            bx0, bx1 = cx - bh, cx + bh
            by0, by1 = cy - bh, cy + bh
            if active_recess:
                if not (bx1 <= active_recess["x0"] + 0.05 or bx0 >= active_recess["x1"] - 0.05
                        or by1 <= active_recess["y0"] + 0.05 or by0 >= active_recess["y1"] - 0.05):
                    continue
            xs_set.update([bx0, bx1])
            ys_set.update([by0, by1])
            active_feats.append({**f, "cx": cx, "cy": cy, "bx0": bx0, "bx1": bx1, "by0": by0, "by1": by1})

        def clean_axis(vals: List[float]) -> List[float]:
            vals = sorted(vals)
            out = [vals[0]]
            for v in vals[1:]:
                if v - out[-1] > 0.05:
                    out.append(v)
            return out

        gx = clean_axis(list(xs_set))
        gy = clean_axis(list(ys_set))
        nx, ny = len(gx) - 1, len(gy) - 1

        def cell_top_z(x0: float, x1: float, y0: float, y1: float) -> float:
            if not active_recess:
                return z_top
            mx, my = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
            if active_recess["x0"] < mx < active_recess["x1"] and active_recess["y0"] < my < active_recess["y1"]:
                return active_recess["z"]
            return z_top

        def find_feat(x0: float, x1: float, y0: float, y1: float) -> Optional[dict]:
            mx, my = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
            for f in active_feats:
                if f["bx0"] < mx < f["bx1"] and f["by0"] < my < f["by1"]:
                    return f
            return None

        def corner_arc(ix: int, iy: int):
            if r <= 0.2:
                return None
            if ix == 0 and iy == 0:
                return (r, r, math.pi, math.pi * 1.5)
            if ix == nx - 1 and iy == 0:
                return (w - r, r, math.pi * 1.5, math.pi * 2.0)
            if ix == nx - 1 and iy == ny - 1:
                return (w - r, h - r, 0.0, math.pi * 0.5)
            if ix == 0 and iy == ny - 1:
                return (r, h - r, math.pi * 0.5, math.pi)
            return None

        n_side = 5
        splits_x: List[List[Optional[List[float]]]] = [[None] * nx for _ in range(ny + 1)]
        splits_y: List[List[Optional[List[float]]]] = [[None] * (nx + 1) for _ in range(ny)]
        z_map = [[cell_top_z(gx[ix], gx[ix + 1], gy[iy], gy[iy + 1]) for ix in range(nx)] for iy in range(ny)]
        f_map = [[find_feat(gx[ix], gx[ix + 1], gy[iy], gy[iy + 1]) for ix in range(nx)] for iy in range(ny)]
        c_map = [[corner_arc(ix, iy) for ix in range(nx)] for iy in range(ny)]

        for iy in range(ny):
            for ix in range(nx):
                if f_map[iy][ix] is None:
                    continue
                x0, x1, y0, y1 = gx[ix], gx[ix + 1], gy[iy], gy[iy + 1]
                sx = [x0 + (x1 - x0) * i / n_side for i in range(1, n_side)]
                sy = [y0 + (y1 - y0) * i / n_side for i in range(1, n_side)]
                splits_x[iy][ix] = sx
                splits_x[iy + 1][ix] = sx
                splits_y[iy][ix] = sy
                splits_y[iy][ix + 1] = sy

        def emit_corner(arc_def, zt: float, segs: int = 12) -> None:
            cx, cy, a0, a1 = arc_def
            arc = [(cx + math.cos(a0 + (a1 - a0) * i / segs) * r,
                    cy + math.sin(a0 + (a1 - a0) * i / segs) * r) for i in range(segs + 1)]
            for i in range(segs):
                a, b = arc[i], arc[i + 1]
                self.tri((cx, cy, zt), (a[0], a[1], zt), (b[0], b[1], zt))
                self.tri((cx, cy, 0.0), (b[0], b[1], 0.0), (a[0], a[1], 0.0))
                self.quad((a[0], a[1], 0.0), (b[0], b[1], 0.0), (b[0], b[1], zt), (a[0], a[1], zt))

        def emit_ring_cell(ix: int, iy: int, f: dict, zt: float) -> None:
            x0, x1, y0, y1 = gx[ix], gx[ix + 1], gy[iy], gy[iy + 1]
            cx, cy, rad = float(f["cx"]), float(f["cy"]), float(f["r"])
            outer: List[Tuple[float, float]] = []
            for i in range(n_side):
                outer.append((x1, y0 + (y1 - y0) * i / n_side))
            for i in range(n_side):
                outer.append((x1 - (x1 - x0) * i / n_side, y1))
            for i in range(n_side):
                outer.append((x0, y1 - (y1 - y0) * i / n_side))
            for i in range(n_side):
                outer.append((x0 + (x1 - x0) * i / n_side, y0))
            inner: List[Tuple[float, float]] = []
            for ox, oy in outer:
                dx, dy = ox - cx, oy - cy
                ln = math.hypot(dx, dy) or 1.0
                inner.append((cx + dx / ln * rad, cy + dy / ln * rad))
            segs = len(outer)
            for i in range(segs):
                ni = (i + 1) % segs
                self.quad((inner[i][0], inner[i][1], zt), (outer[i][0], outer[i][1], zt),
                          (outer[ni][0], outer[ni][1], zt), (inner[ni][0], inner[ni][1], zt))
                self.quad((inner[i][0], inner[i][1], 0.0), (inner[ni][0], inner[ni][1], 0.0),
                          (outer[ni][0], outer[ni][1], 0.0), (outer[i][0], outer[i][1], 0.0))
                if f["kind"] == "hole":
                    self.quad((inner[i][0], inner[i][1], 0.0), (inner[i][0], inner[i][1], zt),
                              (inner[ni][0], inner[ni][1], zt), (inner[ni][0], inner[ni][1], 0.0))
                else:
                    zp = min(zt - 0.6, max(0.4, float(f.get("depth", 2.15))))
                    self.tri((cx, cy, zp), (inner[ni][0], inner[ni][1], zp), (inner[i][0], inner[i][1], zp))
                    self.tri((cx, cy, zt), (inner[i][0], inner[i][1], zt), (inner[ni][0], inner[ni][1], zt))
                    self.quad((inner[i][0], inner[i][1], 0.0), (inner[i][0], inner[i][1], zp),
                              (inner[ni][0], inner[ni][1], zp), (inner[ni][0], inner[ni][1], 0.0))

        def emit_plain_cell(ix: int, iy: int, zt: float) -> None:
            x0, x1, y0, y1 = gx[ix], gx[ix + 1], gy[iy], gy[iy + 1]
            bot = [(x0, y0)] + [(x, y0) for x in (splits_x[iy][ix] or [])] + [(x1, y0)]
            rgt = [(x1, y0)] + [(x1, y) for y in (splits_y[iy][ix + 1] or [])] + [(x1, y1)]
            top = [(x1, y1)] + [(x, y1) for x in reversed(splits_x[iy + 1][ix] or [])] + [(x0, y1)]
            lft = [(x0, y1)] + [(x0, y) for y in reversed(splits_y[iy][ix] or [])] + [(x0, y0)]
            loop = bot[:-1] + rgt[:-1] + top[:-1] + lft[:-1]
            mx, my = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
            for i in range(len(loop)):
                a, b = loop[i], loop[(i + 1) % len(loop)]
                self.tri((mx, my, zt), (a[0], a[1], zt), (b[0], b[1], zt))
                self.tri((mx, my, 0.0), (b[0], b[1], 0.0), (a[0], a[1], 0.0))

            if iy == 0:
                for i in range(len(bot) - 1):
                    a, b = bot[i], bot[i + 1]
                    self.quad((a[0], a[1], 0.0), (b[0], b[1], 0.0), (b[0], b[1], zt), (a[0], a[1], zt))
            if ix == nx - 1:
                for i in range(len(rgt) - 1):
                    a, b = rgt[i], rgt[i + 1]
                    self.quad((a[0], a[1], 0.0), (b[0], b[1], 0.0), (b[0], b[1], zt), (a[0], a[1], zt))
            if iy == ny - 1:
                for i in range(len(top) - 1):
                    a, b = top[i], top[i + 1]
                    self.quad((a[0], a[1], 0.0), (b[0], b[1], 0.0), (b[0], b[1], zt), (a[0], a[1], zt))
            if ix == 0:
                for i in range(len(lft) - 1):
                    a, b = lft[i], lft[i + 1]
                    self.quad((a[0], a[1], 0.0), (b[0], b[1], 0.0), (b[0], b[1], zt), (a[0], a[1], zt))

        for iy in range(ny):
            for ix in range(nx):
                zt = z_map[iy][ix]
                if c_map[iy][ix] is not None:
                    emit_corner(c_map[iy][ix], zt)
                elif f_map[iy][ix] is not None:
                    emit_ring_cell(ix, iy, f_map[iy][ix], zt)
                else:
                    emit_plain_cell(ix, iy, zt)

        for iy in range(ny):
            for ix in range(nx):
                z_here = z_map[iy][ix]
                x0, x1, y0, y1 = gx[ix], gx[ix + 1], gy[iy], gy[iy + 1]
                if ix < nx - 1 and z_here > z_map[iy][ix + 1] + 1e-4:
                    zn = z_map[iy][ix + 1]
                    self.quad((x1, y0, zn), (x1, y1, zn), (x1, y1, z_here), (x1, y0, z_here))
                if ix > 0 and z_here > z_map[iy][ix - 1] + 1e-4:
                    zn = z_map[iy][ix - 1]
                    self.quad((x0, y1, zn), (x0, y0, zn), (x0, y0, z_here), (x0, y1, z_here))
                if iy < ny - 1 and z_here > z_map[iy + 1][ix] + 1e-4:
                    zn = z_map[iy + 1][ix]
                    self.quad((x1, y1, zn), (x0, y1, zn), (x0, y1, z_here), (x1, y1, z_here))
                if iy > 0 and z_here > z_map[iy - 1][ix] + 1e-4:
                    zn = z_map[iy - 1][ix]
                    self.quad((x0, y0, zn), (x1, y0, zn), (x1, y0, z_here), (x0, y0, z_here))

    def check_manifold(self) -> dict:
        half_edges = Counter()
        vol6 = 0.0
        for i0, i1, i2 in self.tris:
            half_edges[(i0, i1)] += 1
            half_edges[(i1, i2)] += 1
            half_edges[(i2, i0)] += 1
            a, b, c = self.verts[i0], self.verts[i1], self.verts[i2]
            vol6 += (
                a[0] * (b[1] * c[2] - b[2] * c[1])
                + a[1] * (b[2] * c[0] - b[0] * c[2])
                + a[2] * (b[0] * c[1] - b[1] * c[0])
            )
        unmatched = sum(1 for (u, v), cnt in half_edges.items() if half_edges.get((v, u), 0) != cnt)
        return {
            "verts": len(self.verts),
            "tris": len(self.tris),
            "unmatched_half_edges": unmatched,
            "volume_mm3": round(vol6 / 6.0, 2),
        }


# =========================================================
# Full SVG parser -> flat painter's-order draw commands
# =========================================================
def parse_points(raw: str) -> List[List[float]]:
    nums = [float(v) for v in re.findall(r"[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", raw or "")]
    return [[nums[i], nums[i + 1]] for i in range(0, len(nums) - 1, 2)]


def path_to_polylines(d: str) -> List[List[List[float]]]:
    """Converts SVG path (M/m/L/l/H/h/V/v/A/a/Z) into polylines."""
    tokens = re.findall(r"[A-Za-z]|[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", d or "")
    polys: List[List[List[float]]] = []
    cur: List[List[float]] = []
    cx = cy = sx = sy = 0.0
    i = 0
    cmd = ""
    while i < len(tokens):
        if tokens[i].isalpha():
            cmd = tokens[i]
            i += 1
            if cmd in ("Z", "z"):
                if cur:
                    cur.append([sx, sy])
                    polys.append(cur)
                    cur = []
                cx, cy = sx, sy
                continue
        if cmd == "M":
            if cur:
                polys.append(cur)
            cx, cy = float(tokens[i]), float(tokens[i + 1])
            sx, sy = cx, cy
            cur = [[cx, cy]]
            i += 2
            cmd = "L"
        elif cmd == "m":
            if cur:
                polys.append(cur)
            cx += float(tokens[i])
            cy += float(tokens[i + 1])
            sx, sy = cx, cy
            cur = [[cx, cy]]
            i += 2
            cmd = "l"
        elif cmd == "L":
            cx, cy = float(tokens[i]), float(tokens[i + 1])
            cur.append([cx, cy])
            i += 2
        elif cmd == "l":
            cx += float(tokens[i])
            cy += float(tokens[i + 1])
            cur.append([cx, cy])
            i += 2
        elif cmd == "H":
            cx = float(tokens[i])
            cur.append([cx, cy])
            i += 1
        elif cmd == "h":
            cx += float(tokens[i])
            cur.append([cx, cy])
            i += 1
        elif cmd == "V":
            cy = float(tokens[i])
            cur.append([cx, cy])
            i += 1
        elif cmd == "v":
            cy += float(tokens[i])
            cur.append([cx, cy])
            i += 1
        elif cmd in ("A", "a"):
            rx, ry = float(tokens[i]), float(tokens[i + 1])
            _rot = float(tokens[i + 2])
            _laf = float(tokens[i + 3])
            sweep = float(tokens[i + 4])
            ex, ey = float(tokens[i + 5]), float(tokens[i + 6])
            i += 7
            if cmd == "a":
                ex += cx
                ey += cy
            # Smooth quarter-arc approximation (matches repeat icon & UI arcs cleanly)
            mx = 0.5 * (cx + ex)
            my = 0.5 * (cy + ey)
            dx, dy = ex - cx, ey - cy
            dist = math.hypot(dx, dy) or 1.0
            nx, ny = -dy / dist, dx / dist
            bulge = min(max(rx, ry), dist * 0.65) * (0.45 if sweep > 0.5 else -0.45)
            ctrl_x, ctrl_y = mx + nx * bulge, my + ny * bulge
            for k in range(1, 7):
                t = k / 6.0
                px = (1 - t) ** 2 * cx + 2 * (1 - t) * t * ctrl_x + t ** 2 * ex
                py = (1 - t) ** 2 * cy + 2 * (1 - t) * t * ctrl_y + t ** 2 * ey
                cur.append([px, py])
            cx, cy = ex, ey
        elif cmd in ("Q", "q"):
            qcx, qcy = float(tokens[i]), float(tokens[i + 1])
            ex, ey = float(tokens[i + 2]), float(tokens[i + 3])
            i += 4
            if cmd == "q":
                qcx += cx; qcy += cy; ex += cx; ey += cy
            for k in range(1, 7):
                t = k / 6.0
                px = (1 - t) ** 2 * cx + 2 * (1 - t) * t * qcx + t ** 2 * ex
                py = (1 - t) ** 2 * cy + 2 * (1 - t) * t * qcy + t ** 2 * ey
                cur.append([px, py])
            cx, cy = ex, ey
        elif cmd in ("C", "c"):
            c1x, c1y = float(tokens[i]), float(tokens[i + 1])
            c2x, c2y = float(tokens[i + 2]), float(tokens[i + 3])
            ex, ey = float(tokens[i + 4]), float(tokens[i + 5])
            i += 6
            if cmd == "c":
                c1x += cx; c1y += cy; c2x += cx; c2y += cy; ex += cx; ey += cy
            for k in range(1, 9):
                t = k / 8.0
                mt = 1 - t
                px = mt**3 * cx + 3 * mt**2 * t * c1x + 3 * mt * t**2 * c2x + t**3 * ex
                py = mt**3 * cy + 3 * mt**2 * t * c1y + 3 * mt * t**2 * c2y + t**3 * ey
                cur.append([px, py])
            cx, cy = ex, ey
        else:
            i += 1
    if cur:
        polys.append(cur)
    return polys


def extract_qr_rects_from_svg(svg_text: str) -> Tuple[List[Tuple[float, float, float, float]], Optional[Tuple[float, float, float, float]]]:
    m_pad = re.search(
        r'<rect[^>]*x="([\d.]+)"[^>]*y="([\d.]+)"[^>]*width="(62)"[^>]*height="(62)"[^>]*fill="#f6f3ed"',
        svg_text,
    )
    pad = tuple(float(m_pad.group(i)) for i in range(1, 5)) if m_pad else None
    rects: List[Tuple[float, float, float, float]] = []
    for pm in re.finditer(r'<path[^>]*d="([^"]+)"', svg_text):
        d = pm.group(1)
        if d.count("h") < 20 or d.count("v") < 20:
            continue
        parsed = []
        for rm in re.finditer(
            r'M\s*([-\d.]+)[,\s]+([-\d.]+)\s*h\s*([-\d.]+)\s*v\s*([-\d.]+)\s*h\s*([-\d.]+)\s*z',
            d,
        ):
            x, y, w, h = float(rm.group(1)), float(rm.group(2)), float(rm.group(3)), float(rm.group(4))
            if w > 0 and h > 0:
                parsed.append((x, y, w, h))
        if len(parsed) > 30:
            rects = parsed
            break
    return rects, pad


def parse_svg_draw_commands(
    svg_text: str,
    svg_w: float,
    svg_h: float,
    base_hex: str,
    cov_svg: Tuple[float, float, float, float],
) -> Tuple[List[dict], List[dict]]:
    """
    Walks track-card.svg in painter's order, returning:
      - commands_main: raised UI layer commands (including dark cutouts -> background color #000000)
      - commands_dim: translucent track bars (fill-opacity < 0.45) to render lower if desired
    Skips <defs>, base background rect, outer decorative stroke border, cover placeholder, and QR path.
    """
    root = ET.fromstring(svg_text)

    def local(tag: str) -> str:
        return tag.split("}")[-1]

    def fnum(v: object, default: float = 0.0) -> float:
        try:
            return float(str(v).strip())
        except Exception:
            return default

    # Colors equivalent to plate background become CUTOUT (drawn as #000000 index 0)
    bg_rgb = hex_to_rgb(base_hex)

    def is_bg_color(h: str) -> bool:
        r, g, b = hex_to_rgb(h)
        return abs(r - bg_rgb[0]) + abs(g - bg_rgb[1]) + abs(b - bg_rgb[2]) < 36

    commands: List[dict] = []
    cov_x, cov_y, cov_w, cov_h = cov_svg

    def walk(el: ET.Element, style: dict) -> None:
        tag = local(el.tag)
        if tag in ("defs", "clipPath", "image", "title", "desc"):
            return

        st = dict(style)
        for key in ("fill", "stroke", "stroke-width", "fill-opacity", "stroke-opacity",
                    "font-size", "font-weight", "font-family", "text-anchor", "stroke-linecap"):
            if key in el.attrib:
                st[key] = el.attrib[key]

        fill_raw = st.get("fill", "#000000").strip()
        stroke_raw = st.get("stroke", "none").strip()
        sw = fnum(st.get("stroke-width"), 1.0)
        fill_op = fnum(st.get("fill-opacity"), 1.0)
        stroke_op = fnum(st.get("stroke-opacity"), 1.0)

        def col_for(raw: str, is_stroke: bool) -> Optional[str]:
            if not raw or raw.lower() == "none":
                return None
            op = stroke_op if is_stroke else fill_op
            if op < 0.12:
                return None
            hx = norm_hex(raw, "")
            if not hx:
                return None
            if is_bg_color(hx):
                return "CUTOUT"
            return hx

        if tag == "rect":
            x = fnum(el.attrib.get("x"), 0.0)
            y = fnum(el.attrib.get("y"), 0.0)
            w = fnum(el.attrib.get("width"), 0.0)
            h = fnum(el.attrib.get("height"), 0.0)
            rx = fnum(el.attrib.get("rx"), 0.0)
            # Skip base plate background
            if x <= 1 and y <= 1 and w >= svg_w - 2 and h >= svg_h - 2:
                return
            # Skip outer subtle border rect
            if x <= 8 and y <= 8 and w >= svg_w - 18 and h >= svg_h - 18 and fill_raw.lower() == "none":
                return
            # Skip cover placeholder interior rect
            if abs(x - cov_x) <= 2 and abs(y - cov_y) <= 2 and abs(w - cov_w) <= 2 and abs(h - cov_h) <= 2:
                return
            # Skip QR white backing pad (built as pure vector box)
            if w == 62 and h == 62 and norm_hex(fill_raw, "") == "#F6F3ED":
                return
            # Skip faint cover border line (we keep a clean crisp bezel separately)
            if abs(w - (cov_w + 4)) <= 3 and abs(h - (cov_h + 4)) <= 3 and fill_raw.lower() == "none":
                return

            fcol = col_for(fill_raw, False)
            scol = col_for(stroke_raw, True)
            if fcol:
                # Dim progress track (fill-opacity ~0.24) still gets extruded softly in same color
                dim = (fill_op < 0.45 and fcol != "CUTOUT")
                commands.append({"t": "rect", "x": x, "y": y, "w": w, "h": h, "rx": rx, "c": fcol, "sw": 0, "dim": dim})
            if scol:
                commands.append({"t": "rect", "x": x, "y": y, "w": w, "h": h, "rx": rx, "c": scol, "sw": max(1.6, sw), "dim": False})

        elif tag == "circle":
            cx = fnum(el.attrib.get("cx"))
            cy = fnum(el.attrib.get("cy"))
            r = fnum(el.attrib.get("r"))
            # Skip mount hole/magnet indicator guides drawn in preview SVG
            if stroke_op < 0.4 and fill_raw.lower() == "none":
                return
            if norm_hex(fill_raw, "") == "#D8D2C6":
                return
            fcol = col_for(fill_raw, False)
            scol = col_for(stroke_raw, True)
            if fcol:
                commands.append({"t": "circle", "cx": cx, "cy": cy, "r": r, "c": fcol, "sw": 0, "dim": False})
            if scol:
                commands.append({"t": "circle", "cx": cx, "cy": cy, "r": r, "c": scol, "sw": max(1.6, sw), "dim": False})

        elif tag == "line":
            scol = col_for(stroke_raw, True)
            if scol:
                commands.append({
                    "t": "line",
                    "x1": fnum(el.attrib.get("x1")),
                    "y1": fnum(el.attrib.get("y1")),
                    "x2": fnum(el.attrib.get("x2")),
                    "y2": fnum(el.attrib.get("y2")),
                    "c": scol,
                    "sw": max(1.6, sw),
                    "dim": False,
                })

        elif tag == "polyline":
            pts = parse_points(el.attrib.get("points", ""))
            scol = col_for(stroke_raw, True)
            if scol and len(pts) >= 2:
                commands.append({"t": "poly", "pts": pts, "closed": False, "c": scol, "sw": max(1.6, sw), "dim": False})

        elif tag == "polygon":
            pts = parse_points(el.attrib.get("points", ""))
            fcol = col_for(fill_raw, False)
            scol = col_for(stroke_raw, True)
            if fcol and len(pts) >= 3:
                commands.append({"t": "poly", "pts": pts, "closed": True, "c": fcol, "sw": 0, "dim": False})
            if scol and len(pts) >= 3:
                commands.append({"t": "poly", "pts": pts, "closed": True, "c": scol, "sw": max(1.6, sw), "dim": False})

        elif tag == "path":
            d = el.attrib.get("d", "")
            # Skip dense QR module path (rendered as pure crisp vector boxes!)
            if d.count("h") >= 20 and d.count("v") >= 20:
                return
            polys = path_to_polylines(d)
            fcol = col_for(fill_raw, False)
            scol = col_for(stroke_raw, True)
            for pts in polys:
                if len(pts) < 2:
                    continue
                is_closed = len(pts) >= 3 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 0.5
                if fcol and is_closed:
                    commands.append({"t": "poly", "pts": pts, "closed": True, "c": fcol, "sw": 0, "dim": False})
                if scol:
                    commands.append({"t": "poly", "pts": pts, "closed": False, "c": scol, "sw": max(1.6, sw), "dim": False})

        elif tag == "text":
            txt = "".join(el.itertext()).strip()
            if not txt:
                return
            fcol = col_for(fill_raw, False)
            if not fcol:
                return
            fs = fnum(st.get("font-size"), 12.0)
            fw = str(st.get("font-weight", "400")).strip().lower()
            bold = fw in ("bold", "600", "700", "800", "900") or fnum(fw, 400) >= 600
            fam = "Consolas" if "mono" in st.get("font-family", "").lower() else "Arial"
            commands.append({
                "t": "text",
                "x": fnum(el.attrib.get("x")),
                "y": fnum(el.attrib.get("y")),
                "text": txt,
                "fs": fs,
                "bold": bold,
                "fam": fam,
                "anchor": st.get("text-anchor", "start").strip(),
                "c": fcol,
                "dim": False,
                "maxW": fnum(el.attrib.get("textLength"), 0.0),
            })

        for child in el:
            walk(child, st)

    walk(root, {"fill": "#000000", "stroke": "none", "stroke-width": "1", "fill-opacity": "1", "stroke-opacity": "1"})

    main_cmds = [c for c in commands if not c.get("dim")]
    dim_cmds = [c for c in commands if c.get("dim")]
    return main_cmds, dim_cmds


def rasterize_commands_with_windows_gdi(
    commands: List[dict],
    svg_w: float,
    svg_h: float,
    scale: float = 2.0,
) -> Optional[Tuple[int, int, Dict[str, List[bytearray]]]]:
    """
    Uses built-in Windows System.Drawing (zero pip installs!) to rasterize real fonts
    and SVG icons in exact painter's order into sharp per-color binary masks.
    Returns (bmp_w, bmp_h, {HEX: mask_rows}) or None if PowerShell/System.Drawing unavailable.
    """
    if os.name != "nt" or not commands:
        return None

    bmp_w = max(120, int(round(svg_w * scale)))
    bmp_h = max(120, int(round(svg_h * scale)))

    # Map each distinct foreground color to a guaranteed unique RGB sentinel color
    fg_colors: List[str] = []
    for c in commands:
        col = c["c"]
        if col != "CUTOUT" and col not in fg_colors:
            fg_colors.append(col)
    if not fg_colors:
        return None

    # Use distinct pure RGB keys (avoid black 0,0,0 which is background/cutout!)
    palette_keys: List[Tuple[int, int, int]] = [
        (255, 0, 0),
        (0, 255, 0),
        (0, 0, 255),
        (255, 255, 0),
        (255, 0, 255),
        (0, 255, 255),
        (255, 128, 0),
        (128, 0, 255),
        (0, 200, 120),
        (200, 120, 0),
    ]
    hex_to_key: Dict[str, Tuple[int, int, int]] = {}
    for idx, hx in enumerate(fg_colors):
        hex_to_key[hx] = palette_keys[idx % len(palette_keys)]

    draw_list = []
    for c in commands:
        col = c["c"]
        rgb = (0, 0, 0) if col == "CUTOUT" else hex_to_key[col]
        draw_list.append({**c, "cr": rgb[0], "cg": rgb[1], "cb": rgb[2]})

    with tempfile.TemporaryDirectory() as td:
        cmd_json = Path(td) / "cmds.json"
        out_raw = Path(td) / "mask.raw"
        ps_file = Path(td) / "render.ps1"
        cmd_json.write_text(json.dumps({"w": bmp_w, "h": bmp_h, "scale": scale, "cmds": draw_list}, ensure_ascii=False), encoding="utf-8")

        ps_code = f"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$data = Get-Content -LiteralPath '{cmd_json}' -Raw -Encoding UTF8 | ConvertFrom-Json
$W = [int]$data.w
$H = [int]$data.h
$S = [double]$data.scale

$bmp = New-Object System.Drawing.Bitmap $W, $H, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::FromArgb(0,0,0))
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::None
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::SingleBitPerPixelGridFit

function Add-RoundRect($path, [double]$x, [double]$y, [double]$w, [double]$h, [double]$rx) {{
  if ($rx -le 0.5) {{
    $path.AddRectangle([System.Drawing.RectangleF]::new($x, $y, $w, $h))
    return
  }}
  $d = [Math]::Min($rx * 2.0, [Math]::Min($w, $h))
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
}}

foreach ($c in $data.cmds) {{
  $col = [System.Drawing.Color]::FromArgb([int]$c.cr, [int]$c.cg, [int]$c.cb)
  $brush = New-Object System.Drawing.SolidBrush $col
  $sw = [float]([double]$c.sw * $S)
  if ($sw -lt 1.0) {{ $sw = 1.0 }}
  $pen = New-Object System.Drawing.Pen $col, $sw
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round

  switch ($c.t) {{
    'rect' {{
      $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
      Add-RoundRect $gp ([double]$c.x * $S) ([double]$c.y * $S) ([double]$c.w * $S) ([double]$c.h * $S) ([double]$c.rx * $S)
      if ([double]$c.sw -gt 0) {{ $g.DrawPath($pen, $gp) }} else {{ $g.FillPath($brush, $gp) }}
      $gp.Dispose()
    }}
    'circle' {{
      $r = [double]$c.r * $S
      $x = [double]$c.cx * $S - $r
      $y = [double]$c.cy * $S - $r
      if ([double]$c.sw -gt 0) {{ $g.DrawEllipse($pen, [float]$x, [float]$y, [float]($r*2), [float]($r*2)) }}
      else {{ $g.FillEllipse($brush, [float]$x, [float]$y, [float]($r*2), [float]($r*2)) }}
    }}
    'line' {{
      $g.DrawLine($pen, [float]([double]$c.x1*$S), [float]([double]$c.y1*$S), [float]([double]$c.x2*$S), [float]([double]$c.y2*$S))
    }}
    'poly' {{
      $pts = @()
      foreach ($p in $c.pts) {{
        $pts += [System.Drawing.PointF]::new([float]([double]$p[0]*$S), [float]([double]$p[1]*$S))
      }}
      if ($pts.Count -ge 2) {{
        if ([bool]$c.closed -and [double]$c.sw -le 0) {{ $g.FillPolygon($brush, $pts) }}
        elseif ([bool]$c.closed) {{ $g.DrawPolygon($pen, $pts) }}
        else {{ $g.DrawLines($pen, $pts) }}
      }}
    }}
    'text' {{
      $fsPx = [float]([Math]::Max(8.0, [double]$c.fs * $S))
      $style = if ([bool]$c.bold) {{ [System.Drawing.FontStyle]::Bold }} else {{ [System.Drawing.FontStyle]::Regular }}
      $font = New-Object System.Drawing.Font ([string]$c.fam), $fsPx, $style, ([System.Drawing.GraphicsUnit]::Pixel)
      $fmt = [System.Drawing.StringFormat]::GenericTypographic
      $sz = $g.MeasureString([string]$c.text, $font, 4000, $fmt)
      $ff = $font.FontFamily
      $ascentPx = $fsPx * $ff.GetCellAscent($style) / $ff.GetEmHeight($style)
      $tx = [float]([double]$c.x * $S)
      $ty = [float]([double]$c.y * $S - $ascentPx)
      $anchor = [string]$c.anchor
      if ($anchor -eq 'middle') {{ $tx -= $sz.Width / 2.0 }}
      elseif ($anchor -eq 'end') {{ $tx -= $sz.Width }}
      $g.DrawString([string]$c.text, $font, $brush, $tx, $ty, $fmt)
      $font.Dispose()
    }}
  }}
  $brush.Dispose()
  $pen.Dispose()
}}

$g.Dispose()
$rect = [System.Drawing.Rectangle]::new(0, 0, $W, $H)
$bd = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$stride = [Math]::Abs($bd.Stride)
$raw = New-Object byte[] ($stride * $H)
[System.Runtime.InteropServices.Marshal]::Copy($bd.Scan0, $raw, 0, $raw.Length)
$bmp.UnlockBits($bd)
$bmp.Dispose()

# Pack tight RGB (strip stride padding)
$out = New-Object byte[] ($W * $H * 3)
for ($y = 0; $y -lt $H; $y++) {{
  [Buffer]::BlockCopy($raw, $y * $stride, $out, $y * $W * 3, $W * 3)
}}
[System.IO.File]::WriteAllBytes('{out_raw}', $out)
"""
        ps_file.write_text(ps_code, encoding="utf-8-sig")
        try:
            subprocess.run(
                ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps_file)],
                check=True,
                capture_output=True,
                text=True,
            )
        except Exception as exc:
            print(f"WARN: System.Drawing render failed ({exc}); using fallback geometry.")
            return None

        raw = out_raw.read_bytes()

    # Format24bppRgb in Windows GDI is stored as BGR!
    key_to_hex = {v: k for k, v in hex_to_key.items()}
    masks: Dict[str, List[bytearray]] = {hx: [bytearray(bmp_w) for _ in range(bmp_h)] for hx in fg_colors}

    idx = 0
    for y in range(bmp_h):
        for x in range(bmp_w):
            b = raw[idx]; g = raw[idx + 1]; r = raw[idx + 2]
            idx += 3
            if r == 0 and g == 0 and b == 0:
                continue
            hx = key_to_hex.get((r, g, b))
            if hx is not None:
                masks[hx][y][x] = 1

    # Drop completely empty color layers
    masks = {hx: m for hx, m in masks.items() if any(any(row) for row in m)}
    return bmp_w, bmp_h, masks


def maybe_download_cover(cover_url: str, target_dir: Path) -> Optional[Path]:
    url = str(cover_url or "").strip()
    if not url or not re.match(r"^https?://", url, re.I):
        return None
    out = target_dir / "cover.jpg"
    if out.exists() and out.stat().st_size > 1000:
        return out
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "KONTUR3D-TrackBuilder/1.0"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = resp.read()
        if data and len(data) > 1000:
            out.write_bytes(data)
            print(f"OK cover downloaded: {out.name} ({len(data):,} bytes)")
            return out
    except Exception as exc:
        print(f"INFO: Не удалось скачать обложку автоматически ({exc}).")
    return None


def build_stand(plate_w: float, base_mm: float, hex_color: str) -> Tuple[MeshBuilder, float, float]:
    stand = MeshBuilder("Track_Stand", hex_color)
    stand_w = max(60.0, min(plate_w * 0.82, 130.0))
    slot_w = base_mm + 0.45
    depth = 34.0
    foot_h = 4.6
    rail_h = 16.0
    wall_t = 7.0
    sy0 = 0.5 * (depth - slot_w)
    sy1 = sy0 + slot_w
    stand.add_box(0.0, 0.0, 0.0, stand_w, depth, foot_h)
    stand.add_box(0.0, sy0 - wall_t, foot_h, stand_w, sy0, foot_h + rail_h)
    stand.add_box(0.0, sy1, foot_h, stand_w, sy1 + wall_t, foot_h + rail_h)
    return stand, stand_w, depth


def build_relief_cover_mesh(
    cover_path: Path,
    cover_w: float,
    cover_h: float,
    pocket_depth: float,
    relief_mm: float,
    grid_n: int,
    hex_color: str,
) -> Optional[MeshBuilder]:
    try:
        from PIL import Image  # type: ignore
    except ImportError:
        print("INFO: Для 3D-рельефа обложки нужен Pillow (pip install pillow). Оригинал cover.jpg сохранён рядом.")
        return None

    clearance = 0.25
    pw = max(10.0, cover_w - clearance * 2)
    ph = max(10.0, cover_h - clearance * 2)
    n = max(24, min(200, int(grid_n)))

    img = Image.open(cover_path).convert("L")
    iw, ih = img.size
    target_ratio = pw / ph
    src_ratio = iw / ih
    if src_ratio > target_ratio:
        nw = int(ih * target_ratio)
        left = (iw - nw) // 2
        img = img.crop((left, 0, left + nw, ih))
    else:
        nh = int(iw / target_ratio)
        top = (ih - nh) // 2
        img = img.crop((0, top, iw, top + nh))
    img = img.resize((n + 1, n + 1))
    px = img.load()

    base_floor = max(0.8, pocket_depth * 0.55)
    mesh = MeshBuilder("Cover_Relief", hex_color)

    def z_at(ix: int, iy: int) -> float:
        return base_floor + (px[ix, n - iy] / 255.0) * relief_mm

    dx, dy = pw / n, ph / n
    for iy in range(n):
        for ix in range(n):
            x0, x1, y0, y1 = ix * dx, (ix + 1) * dx, iy * dy, (iy + 1) * dy
            mesh.quad((x0, y0, z_at(ix, iy)), (x1, y0, z_at(ix + 1, iy)),
                      (x1, y1, z_at(ix + 1, iy + 1)), (x0, y1, z_at(ix, iy + 1)))
            mesh.quad((x0, y0, 0.0), (x0, y1, 0.0), (x1, y1, 0.0), (x1, y0, 0.0))
    for ix in range(n):
        x0, x1 = ix * dx, (ix + 1) * dx
        mesh.quad((x0, 0.0, 0.0), (x1, 0.0, 0.0), (x1, 0.0, z_at(ix + 1, 0)), (x0, 0.0, z_at(ix, 0)))
        mesh.quad((x1, ph, 0.0), (x0, ph, 0.0), (x0, ph, z_at(ix, n)), (x1, ph, z_at(ix + 1, n)))
    for iy in range(n):
        y0, y1 = iy * dy, (iy + 1) * dy
        mesh.quad((0.0, y1, 0.0), (0.0, y0, 0.0), (0.0, y0, z_at(0, iy)), (0.0, y1, z_at(0, iy + 1)))
        mesh.quad((pw, y0, 0.0), (pw, y1, 0.0), (pw, y1, z_at(n, iy + 1)), (pw, y0, z_at(n, iy)))
    return mesh


def write_3mf(objects: List[Tuple[MeshBuilder, float, float, float]], out_path: Path) -> None:
    colors: List[str] = []
    cidx: Dict[str, int] = {}
    for m, _, _, _ in objects:
        if m.hex_color not in cidx:
            cidx[m.hex_color] = len(colors)
            colors.append(m.hex_color)

    mat_xml = "\n".join(f'        <base name="PLA_{c[1:]}" displaycolor="{c}FF"/>' for c in colors)
    objs_xml = []
    part_entries = []
    standalone_entries = []

    for idx, (m, tx, ty, tz) in enumerate(objects):
        oid = idx + 2
        pi = cidx[m.hex_color]
        ext_num = pi + 1  # 1-based extruder/AMS slot index in Bambu Studio / OrcaSlicer
        verts = "\n".join(f'          <vertex x="{x:.3f}" y="{y:.3f}" z="{z:.3f}"/>' for x, y, z in m.verts)
        tris = "\n".join(f'          <triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in m.tris)
        safe_name = m.name.replace("&", "&amp;").replace("<", "&lt;").replace('"', "&quot;")
        objs_xml.append(
            f'    <object id="{oid}" name="{safe_name}" type="model" pid="1" pindex="{pi}">\n'
            f'      <mesh>\n        <vertices>\n{verts}\n        </vertices>\n'
            f'        <triangles>\n{tris}\n        </triangles>\n      </mesh>\n    </object>'
        )
        # Keep stand & cover relief as separate movable objects on the build plate;
        # group plaque body + UI + text + QR into one locked multi-color assembly!
        if m.name in ("Track_Stand", "Cover_Relief"):
            standalone_entries.append((oid, safe_name, ext_num, tx, ty, tz))
        else:
            part_entries.append((oid, safe_name, ext_num, tx, ty, tz))

    parent_id = len(objects) + 2
    comp_xml = "\n".join(
        f'        <component objectid="{oid}" transform="1 0 0 0 1 0 0 0 1 {tx:.3f} {ty:.3f} {tz:.3f}"/>'
        for oid, _, _, tx, ty, tz in part_entries
    )
    objs_xml.append(
        f'    <object id="{parent_id}" name="Trackkontur_Plaque" type="model">\n'
        f'      <components>\n{comp_xml}\n      </components>\n    </object>'
    )

    build_xml = [f'    <item objectid="{parent_id}" transform="1 0 0 0 1 0 0 0 1 0.000 0.000 0.000"/>']
    for oid, _, _, tx, ty, tz in standalone_entries:
        build_xml.append(f'    <item objectid="{oid}" transform="1 0 0 0 1 0 0 0 1 {tx:.3f} {ty:.3f} {tz:.3f}"/>')

    model_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n'
        '  <metadata name="Application">BambuStudio-01.10.00.00</metadata>\n'
        '  <metadata name="BambuStudio:3mfVersion">1</metadata>\n'
        '  <metadata name="Title">KONTUR 3D Trackkontur</metadata>\n'
        '  <resources>\n'
        f'    <basematerials id="1">\n{mat_xml}\n    </basematerials>\n'
        + "\n".join(objs_xml)
        + "\n  </resources>\n  <build>\n"
        + "\n".join(build_xml)
        + "\n  </build>\n</model>\n"
    )

    # Bambu Studio / OrcaSlicer Metadata/model_settings.config (auto-assigns AMS slots!)
    ms_parts = "\n".join(
        f'    <part id="{oid}" subtype="normal_part">\n'
        f'      <metadata key="name" value="{safe_name}"/>\n'
        f'      <metadata key="extruder" value="{ext_num}"/>\n'
        f'    </part>'
        for oid, safe_name, ext_num, _, _, _ in part_entries
    )
    ms_standalone = "\n".join(
        f'  <object id="{oid}">\n'
        f'    <metadata key="name" value="{safe_name}"/>\n'
        f'    <metadata key="extruder" value="{ext_num}"/>\n'
        f'  </object>'
        for oid, safe_name, ext_num, _, _, _ in standalone_entries
    )
    plate_instances = [
        f'    <model_instance>\n      <metadata key="object_id" value="{parent_id}"/>\n      <metadata key="instance_id" value="0"/>\n    </model_instance>'
    ] + [
        f'    <model_instance>\n      <metadata key="object_id" value="{oid}"/>\n      <metadata key="instance_id" value="0"/>\n    </model_instance>'
        for oid, _, _, _, _, _ in standalone_entries
    ]
    model_settings_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<config>\n'
        f'  <object id="{parent_id}">\n'
        '    <metadata key="name" value="Trackkontur_Plaque"/>\n'
        '    <metadata key="extruder" value="1"/>\n'
        f'{ms_parts}\n'
        '  </object>\n'
        + (ms_standalone + "\n" if ms_standalone else "")
        + '  <plate>\n'
        '    <metadata key="plater_id" value="1"/>\n'
        + "\n".join(plate_instances) + "\n"
        + '  </plate>\n'
        '</config>\n'
    )

    # Bambu Studio / OrcaSlicer Metadata/project_settings.config (filament colours + Arachne walls!)
    project_settings_json = json.dumps({
        "filament_type": ["PLA"] * len(colors),
        "filament_colour": colors,
        "wall_generator": "arachne",
        "layer_height": "0.2",
        "initial_layer_print_height": "0.2",
    }, ensure_ascii=False, indent=2)

    content_types = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n'
        '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n'
        '  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n'
        '  <Default Extension="config" ContentType="application/octet-stream"/>\n'
        '</Types>\n'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
        '  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n'
        '</Relationships>\n'
    )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types.encode("utf-8"))
        zf.writestr("_rels/.rels", rels.encode("utf-8"))
        zf.writestr("3D/3dmodel.model", model_xml.encode("utf-8"))
        zf.writestr("Metadata/model_settings.config", model_settings_xml.encode("utf-8"))
        zf.writestr("Metadata/project_settings.config", project_settings_json.encode("utf-8"))


def write_stl(objects: List[Tuple[MeshBuilder, float, float, float]], out_path: Path) -> None:
    total_tris = sum(len(m.tris) for m, _, _, _ in objects)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(b"KONTUR 3D Trackkontur Binary STL".ljust(80, b"\x00"))
        f.write(struct.pack("<I", total_tris))
        for m, tx, ty, tz in objects:
            v = m.verts
            for i0, i1, i2 in m.tris:
                ax, ay, az = v[i0][0] + tx, v[i0][1] + ty, v[i0][2] + tz
                bx, by, bz = v[i1][0] + tx, v[i1][1] + ty, v[i1][2] + tz
                cx, cy, cz = v[i2][0] + tx, v[i2][1] + ty, v[i2][2] + tz
                ux, uy, uz = bx - ax, by - ay, bz - az
                vx, vy, vz = cx - ax, cy - ay, cz - az
                nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
                ln = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
                f.write(struct.pack("<12fH", nx / ln, ny / ln, nz / ln, ax, ay, az, bx, by, bz, cx, cy, cz, 0))


def build_from_order(
    order: dict,
    svg_text: Optional[str],
    cover_path: Optional[Path],
    base_mm: float,
    pocket_mm: float,
    relief_mm: float,
    relief_grid: int,
    add_relief: bool,
    ui_scale: float = 2.0,
) -> List[Tuple[MeshBuilder, float, float, float]]:
    w_mm = float(order["width_mm"])
    h_mm = float(order["height_mm"])
    corner_r = float(order.get("corner_rx_mm", 7.5))
    vb_w = float((order.get("svg_viewbox") or {}).get("w", 360.0))
    vb_h = float((order.get("svg_viewbox") or {}).get("h", 576.0))
    mm_per_px = w_mm / vb_w

    base_hex = norm_hex((order.get("base_color") or {}).get("hex"), "#161716")
    text_hex = norm_hex((order.get("text_color") or {}).get("hex"), "#F4F1EA")
    mount_id = str(order.get("mount_id", "flat"))

    cov = order.get("cover_rect_mm") or {"x": 8.0, "y": 19.3, "w": 104.0, "h": 104.0}
    recess = {
        "x0": float(cov["x"]),
        "x1": float(cov["x"]) + float(cov["w"]),
        "y0": h_mm - (float(cov["y"]) + float(cov["h"])),
        "y1": h_mm - float(cov["y"]),
        "depth": pocket_mm,
    }
    cov_svg = (
        float(cov["x"]) / mm_per_px,
        float(cov["y"]) / mm_per_px,
        float(cov["w"]) / mm_per_px,
        float(cov["h"]) / mm_per_px,
    )

    features: List[dict] = []
    if mount_id == "holes":
        for h_item in order.get("holes_mm") or []:
            features.append({
                "kind": "hole",
                "cx": float(h_item["cx"]),
                "cy": h_mm - float(h_item["cy"]),
                "r": float(h_item.get("r", 2.1)),
                "box_half": 4.2,
            })
    elif mount_id == "magnet":
        for mg in order.get("magnets_mm") or []:
            features.append({
                "kind": "pocket",
                "cx": float(mg["cx"]),
                "cy": h_mm - float(mg["cy"]),
                "r": float(mg.get("r", 5.15)),
                "box_half": 6.6,
                "depth": min(base_mm - 0.8, float(mg.get("depth", 2.15))),
            })

    base_mesh = MeshBuilder("Track_Base", base_hex)
    base_mesh.add_structured_plate(w_mm, h_mm, base_mm, corner_r, features, recess=recess)
    objects: List[Tuple[MeshBuilder, float, float, float]] = [(base_mesh, 0.0, 0.0, 0.0)]

    # Render FULL 1-to-1 UI from track-card.svg (real text, fonts, icons, cutouts, multi-color!)
    rendered_ui = False
    if svg_text:
        main_cmds, dim_cmds = parse_svg_draw_commands(svg_text, vb_w, vb_h, base_hex, cov_svg)
        # Render dim track bars (progress track background) lower (+0.4 mm)
        if dim_cmds:
            dim_res = rasterize_commands_with_windows_gdi(dim_cmds, vb_w, vb_h, scale=ui_scale)
            if dim_res:
                _, _, dim_masks = dim_res
                for hx, mask in dim_masks.items():
                    dm = MeshBuilder(f"Track_UI_Dim_{hx[1:]}", hx)
                    dm.add_binary_mask_layer(mask, w_mm, h_mm, base_mm, base_mm + 0.4)
                    if dm.tris:
                        objects.append((dm, 0.0, 0.0, 0.0))

        # Render crisp full-relief UI + text + icons (+0.8 mm)
        if main_cmds:
            ui_res = rasterize_commands_with_windows_gdi(main_cmds, vb_w, vb_h, scale=ui_scale)
            if ui_res:
                _, _, ui_masks = ui_res
                for hx, mask in ui_masks.items():
                    um = MeshBuilder(f"Track_UI_{hx[1:]}", hx)
                    um.add_binary_mask_layer(mask, w_mm, h_mm, base_mm, base_mm + 0.8)
                    if um.tris:
                        objects.append((um, 0.0, 0.0, 0.0))
                        rendered_ui = True

    # Fallback bezel if no SVG or non-Windows without System.Drawing
    if not rendered_ui:
        ui_mesh = MeshBuilder("Track_UI", text_hex)
        b = 1.0
        x0, y0, x1, y1 = recess["x0"] - b, recess["y0"] - b, recess["x1"] + b, recess["y1"] + b
        ui_mesh.add_box(x0, y0, base_mm, x1, y0 + b, base_mm + 0.8)
        ui_mesh.add_box(x0, y1 - b, base_mm, x1, y1, base_mm + 0.8)
        ui_mesh.add_box(x0, y0 + b, base_mm, x0 + b, y1 - b, base_mm + 0.8)
        ui_mesh.add_box(x1 - b, y0 + b, base_mm, x1, y1 - b, base_mm + 0.8)
        objects.append((ui_mesh, 0.0, 0.0, 0.0))

    # Crisp vector QR code extracted from SVG
    if order.get("qr_enabled") and svg_text:
        qr_rects, pad = extract_qr_rects_from_svg(svg_text)
        if qr_rects:
            qr_pad = MeshBuilder("Track_QR_Pad", "#F6F3ED")
            qr_code = MeshBuilder("Track_QR_Code", "#141514")
            if pad:
                px, py, pw, ph = pad
                qr_pad.add_box(px * mm_per_px, h_mm - (py + ph) * mm_per_px, base_mm,
                               (px + pw) * mm_per_px, h_mm - py * mm_per_px, base_mm + 0.4)
            else:
                qr_info = order.get("qr_rect_mm")
                if qr_info:
                    qx, qy, qw, qh = float(qr_info["x"]), float(qr_info["y"]), float(qr_info["w"]), float(qr_info["h"])
                    qr_pad.add_box(qx, h_mm - (qy + qh), base_mm, qx + qw, h_mm - qy, base_mm + 0.4)
            z_qr0, z_qr1 = base_mm + 0.4, base_mm + 1.0
            for rx, ry, rw, rh in qr_rects:
                qr_code.add_box(rx * mm_per_px, h_mm - (ry + rh) * mm_per_px, z_qr0,
                                (rx + rw) * mm_per_px, h_mm - ry * mm_per_px, z_qr1)
            objects.append((qr_pad, 0.0, 0.0, 0.0))
            objects.append((qr_code, 0.0, 0.0, 0.0))

    if mount_id == "stand":
        stand_mesh, stand_w, stand_d = build_stand(w_mm, base_mm, base_hex)
        objects.append((stand_mesh, 0.5 * (w_mm - stand_w), -(stand_d + 14.0), 0.0))

    if add_relief and cover_path and cover_path.exists():
        rel_mesh = build_relief_cover_mesh(cover_path, float(cov["w"]), float(cov["h"]),
                                           pocket_mm, relief_mm, relief_grid, "#EAE4D8")
        if rel_mesh is not None:
            objects.append((rel_mesh, w_mm + 12.0, recess["y0"], 0.0))

    return objects


def find_neighbor_files(script_dir: Path) -> Tuple[Optional[Path], Optional[Path], Optional[Path]]:
    order_json: Optional[Path] = None
    if (script_dir / "track-order.json").exists():
        order_json = script_dir / "track-order.json"
    else:
        candidates = sorted(p for p in script_dir.glob("*.json") if p.is_file() and not p.name.startswith("."))
        if len(candidates) == 1:
            order_json = candidates[0]
        elif candidates:
            pref = [p for p in candidates if "order" in p.stem.lower()]
            order_json = (pref or candidates)[0]

    svg_path: Optional[Path] = None
    if (script_dir / "track-card.svg").exists():
        svg_path = script_dir / "track-card.svg"
    else:
        svgs = sorted(p for p in script_dir.glob("*.svg") if p.is_file())
        if len(svgs) == 1:
            svg_path = svgs[0]
        elif svgs:
            pref = [p for p in svgs if "track" in p.stem.lower()]
            svg_path = (pref or svgs)[0]

    cover_path: Optional[Path] = None
    for name in ("cover.jpg", "cover.jpeg", "cover.png", "cover.webp"):
        p = script_dir / name
        if p.exists():
            cover_path = p
            break

    return order_json, svg_path, cover_path


def main() -> int:
    script_dir = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description="KONTUR 3D — Trackkontur .3MF / .STL builder (1:1 SVG + text + icons)")
    ap.add_argument("order_json", type=Path, nargs="?", default=None, help="Путь к track-order.json (по умолчанию рядом со скриптом)")
    ap.add_argument("--svg", type=Path, default=None, help="Опционально: track-card.svg (по умолчанию рядом со скриптом)")
    ap.add_argument("--cover", type=Path, default=None, help="Опционально: cover.jpg (по умолчанию рядом со скриптом)")
    ap.add_argument("--out", type=Path, default=None, help="Выходной .3mf (по умолчанию track.3mf рядом со скриптом)")
    ap.add_argument("--stl", type=Path, default=None, help="Опционально: дополнительный бинарный .stl")
    ap.add_argument("--base-mm", type=float, default=3.2, help="Толщина основы, мм (3.2)")
    ap.add_argument("--pocket-mm", type=float, default=1.0, help="Глубина паза под обложку, мм (1.0)")
    ap.add_argument("--ui-scale", type=float, default=2.0, help="Детализация UI/шрифтов (2.0 ≈ 0.17 мм/пикс)")
    ap.add_argument("--relief", action="store_true", help="Добавить 3D-барельеф обложки (нужен Pillow)")
    ap.add_argument("--relief-mm", type=float, default=0.8, help="Высота рельефа обложки, мм (0.8)")
    ap.add_argument("--relief-grid", type=int, default=120, help="Сетка рельефа (120)")
    args = ap.parse_args()

    auto_mode = args.order_json is None
    auto_json, auto_svg, auto_cover = find_neighbor_files(script_dir)

    order_path = args.order_json or auto_json
    svg_path = args.svg if args.svg is not None else auto_svg
    cover_path = args.cover if args.cover is not None else auto_cover

    if order_path is None or not order_path.exists():
        print(f"Не найден track-order.json в папке: {script_dir}")
        print("Положите track-order.json и track-card.svg рядом со скриптом build_track_3mf.py и запустите снова.")
        if auto_mode:
            try:
                input("\nНажмите Enter, чтобы закрыть окно...")
            except EOFError:
                pass
        return 1

    order = json.loads(order_path.read_text(encoding="utf-8"))
    if cover_path is None and order.get("cover_url"):
        cover_path = maybe_download_cover(str(order["cover_url"]), order_path.parent)

    print(f"Папка: {order_path.parent}")
    print(f"JSON:  {order_path.name}")
    print(f"SVG:   {svg_path.name if (svg_path and svg_path.exists()) else 'нет'}")
    print(f"Cover: {cover_path.name if (cover_path and cover_path.exists()) else 'нет'}")

    svg_text = svg_path.read_text(encoding="utf-8") if (svg_path and svg_path.exists()) else None
    out_3mf = args.out or (script_dir / "track.3mf" if auto_mode else order_path.with_suffix(".3mf"))

    objects = build_from_order(
        order=order,
        svg_text=svg_text,
        cover_path=cover_path,
        base_mm=max(2.2, args.base_mm),
        pocket_mm=max(0.4, args.pocket_mm),
        relief_mm=max(0.3, args.relief_mm),
        relief_grid=args.relief_grid,
        add_relief=bool(args.relief),
        ui_scale=max(1.2, min(3.0, args.ui_scale)),
    )

    write_3mf(objects, out_3mf)
    print(f"OK 3MF: {out_3mf} ({out_3mf.stat().st_size:,} bytes)")
    if args.stl:
        write_stl(objects, args.stl)
        print(f"OK STL: {args.stl} ({args.stl.stat().st_size:,} bytes)")

    for m, tx, ty, tz in objects:
        info = m.check_manifold()
        print(f"  - {m.name:18s} {m.hex_color} | tris={info['tris']:6d} verts={info['verts']:6d} "
              f"vol={info['volume_mm3']:9.1f} mm^3 unmatched_edges={info['unmatched_half_edges']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
