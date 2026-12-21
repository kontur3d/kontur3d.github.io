#!/usr/bin/env python3
"""
KONTUR 3D — Локальный генератор многоцветных 3D-карт (.3MF / .STL) из map.osm (Skykontur).

Решает проблему «качается map.osm — что с ним делать?»:
  Просто положите map.osm из заказа Telegram в папку tools/ (рядом со скриптом)
  и запустите:
      python build_map_3mf.py
  Или укажите параметры вручную:
      python build_map_3mf.py map.osm --size 150 --scheme color4

Выход: предкрашенный многоцветный map.3mf для Bambu Studio / OrcaSlicer
(открывать через Файл -> Открыть проект / File -> Open Project):
  - Map_Base: подложка + аккуратная рамка по периметру
  - Map_Water: реки, озёра, пруды (синий слот AMS в схеме color4)
  - Map_Green: парки, скверы, леса (зелёный слот AMS в схеме color4)
  - Map_Roads: дорожная сеть (улицы, проспекты)
  - Map_Buildings: объёмные 3D-здания с учётом реальной этажности из OSM

Зависимости: только стандартная библиотека Python 3 (0 установок!).
"""

from __future__ import annotations

import argparse
import json
import math
import re
import struct
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple


Point2 = Tuple[float, float]
Point3 = Tuple[float, float, float]
Tri = Tuple[int, int, int]


SCHEMES = {
    "color4": {
        "base": "#1B1C1A",       # Тёмная основа + рамка
        "water": "#2563EB",      # Вода (синий)
        "green": "#1D6B43",      # Зелень / парки (зелёный)
        "roads": "#1B1C1A",      # Дороги (объединяются с основой или чуть выше)
        "buildings": "#F4F4F2",  # Здания (белый)
    },
    "bw": {
        "base": "#1B1C1A",
        "water": "#1B1C1A",
        "green": "#1B1C1A",
        "roads": "#F4F4F2",
        "buildings": "#F4F4F2",
    },
    "white": {
        "base": "#F4F4F2",
        "water": "#F4F4F2",
        "green": "#F4F4F2",
        "roads": "#F4F4F2",
        "buildings": "#F4F4F2",
    },
}


class MeshBuilder:
    def __init__(self, name: str, hex_color: str) -> None:
        self.name = name
        self.hex_color = hex_color.upper()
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
        self.quad(p001, p101, p111, p011)
        self.quad(p000, p010, p110, p100)
        self.quad(p000, p100, p101, p001)
        self.quad(p110, p010, p011, p111)
        self.quad(p100, p110, p111, p101)
        self.quad(p010, p000, p001, p011)

    def add_extruded_polygon(self, poly: List[Point2], z0: float, z1: float) -> None:
        """Extrudes a simple 2D polygon (automatically ensured CCW) into a closed solid."""
        pts = clean_polygon(poly)
        if len(pts) < 3 or z1 <= z0 + 1e-4:
            return
        if signed_area(pts) < 0:
            pts = list(reversed(pts))
        tris_2d = earclip_triangulate(pts)
        if not tris_2d:
            return
        # Top (+Z) and Bottom (-Z)
        for a, b, c in tris_2d:
            self.tri((a[0], a[1], z1), (b[0], b[1], z1), (c[0], c[1], z1))
            self.tri((a[0], a[1], z0), (c[0], c[1], z0), (b[0], b[1], z0))
        # Side walls (outward normals for CCW perimeter)
        n = len(pts)
        for i in range(n):
            p0 = pts[i]
            p1 = pts[(i + 1) % n]
            self.quad(
                (p0[0], p0[1], z0),
                (p1[0], p1[1], z0),
                (p1[0], p1[1], z1),
                (p0[0], p0[1], z1),
            )

    def add_polyline_ribbon(
        self,
        pts: List[Point2],
        half_w: float,
        z0: float,
        z1: float,
        clip_min: float,
        clip_max: float,
    ) -> None:
        """Extrudes each segment of a road/river polyline as a clean rectangular prism clipped to map."""
        for i in range(len(pts) - 1):
            p0 = pts[i]
            p1 = pts[i + 1]
            dx = p1[0] - p0[0]
            dy = p1[1] - p0[1]
            seg_len = math.hypot(dx, dy)
            if seg_len < 0.08:
                continue
            nx = -dy / seg_len * half_w
            ny = dx / seg_len * half_w
            # Slight longitudinal overlap for seamless corners
            ux = dx / seg_len * (half_w * 0.65)
            uy = dy / seg_len * (half_w * 0.65)
            rect = [
                (p0[0] - ux - nx, p0[1] - uy - ny),
                (p1[0] + ux - nx, p1[1] + uy - ny),
                (p1[0] + ux + nx, p1[1] + uy + ny),
                (p0[0] - ux + nx, p0[1] - uy + ny),
            ]
            clipped = clip_polygon_rect(rect, clip_min, clip_min, clip_max, clip_max)
            if len(clipped) >= 3:
                self.add_extruded_polygon(clipped, z0, z1)


def signed_area(pts: List[Point2]) -> float:
    a = 0.0
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        a += x0 * y1 - x1 * y0
    return 0.5 * a


def clean_polygon(pts: List[Point2], eps: float = 0.02) -> List[Point2]:
    out: List[Point2] = []
    for p in pts:
        if not out or math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) > eps:
            out.append(p)
    if len(out) > 1 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) <= eps:
        out.pop()
    # Remove near-collinear consecutive vertices
    cleaned: List[Point2] = []
    n = len(out)
    if n < 3:
        return []
    for i in range(n):
        a = out[(i - 1) % n]
        b = out[i]
        c = out[(i + 1) % n]
        cross = abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]))
        if cross > 1e-5:
            cleaned.append(b)
    return cleaned if len(cleaned) >= 3 else out


def clip_polygon_rect(
    poly: List[Point2], xmin: float, ymin: float, xmax: float, ymax: float
) -> List[Point2]:
    """Sutherland-Hodgman polygon clipping against [xmin, xmax] x [ymin, ymax]."""

    def clip_edge(pts: List[Point2], inside, intersect) -> List[Point2]:
        if not pts:
            return []
        res: List[Point2] = []
        prev = pts[-1]
        prev_in = inside(prev)
        for cur in pts:
            cur_in = inside(cur)
            if cur_in:
                if not prev_in:
                    res.append(intersect(prev, cur))
                res.append(cur)
            elif prev_in:
                res.append(intersect(prev, cur))
            prev, prev_in = cur, cur_in
        return res

    def ix_x(a: Point2, b: Point2, x: float) -> Point2:
        dx = b[0] - a[0]
        t = 0.0 if abs(dx) < 1e-12 else (x - a[0]) / dx
        return (x, a[1] + t * (b[1] - a[1]))

    def ix_y(a: Point2, b: Point2, y: float) -> Point2:
        dy = b[1] - a[1]
        t = 0.0 if abs(dy) < 1e-12 else (y - a[1]) / dy
        return (a[0] + t * (b[0] - a[0]), y)

    out = list(poly)
    out = clip_edge(out, lambda p: p[0] >= xmin, lambda a, b: ix_x(a, b, xmin))
    out = clip_edge(out, lambda p: p[0] <= xmax, lambda a, b: ix_x(a, b, xmax))
    out = clip_edge(out, lambda p: p[1] >= ymin, lambda a, b: ix_y(a, b, ymin))
    out = clip_edge(out, lambda p: p[1] <= ymax, lambda a, b: ix_y(a, b, ymax))
    return out


def point_in_tri(p: Point2, a: Point2, b: Point2, c: Point2) -> bool:
    def sign(p1: Point2, p2: Point2, p3: Point2) -> float:
        return (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])

    d1 = sign(p, a, b)
    d2 = sign(p, b, c)
    d3 = sign(p, c, a)
    has_neg = (d1 < -1e-9) or (d2 < -1e-9) or (d3 < -1e-9)
    has_pos = (d1 > 1e-9) or (d2 > 1e-9) or (d3 > 1e-9)
    return not (has_neg and has_pos)


def earclip_triangulate(pts: List[Point2]) -> List[Tuple[Point2, Point2, Point2]]:
    """Simple, deterministic ear-clipping triangulation for CCW polygons."""
    poly = list(pts)
    tris: List[Tuple[Point2, Point2, Point2]] = []
    guard = len(poly) * len(poly) + 16
    while len(poly) > 3 and guard > 0:
        guard -= 1
        ear_found = False
        n = len(poly)
        for i in range(n):
            a = poly[(i - 1) % n]
            b = poly[i]
            c = poly[(i + 1) % n]
            cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if cross <= 1e-7:
                continue
            contains = False
            for j in range(n):
                if j in ((i - 1) % n, i, (i + 1) % n):
                    continue
                if point_in_tri(poly[j], a, b, c):
                    contains = True
                    break
            if not contains:
                tris.append((a, b, c))
                poly.pop(i)
                ear_found = True
                break
        if not ear_found:
            break
    if len(poly) == 3:
        tris.append((poly[0], poly[1], poly[2]))
    return tris


def parse_height_m(tags: Dict[str, str]) -> float:
    raw_h = tags.get("height") or tags.get("building:height") or ""
    m = re.search(r"(\d+(?:[.,]\d+)?)", raw_h)
    if m:
        val = float(m.group(1).replace(",", "."))
        if 2.0 <= val <= 400.0:
            return val
    raw_lvl = tags.get("building:levels") or ""
    m2 = re.search(r"(\d+(?:[.,]\d+)?)", raw_lvl)
    if m2:
        lvls = float(m2.group(1).replace(",", "."))
        if 1.0 <= lvls <= 120.0:
            return lvls * 3.2
    btype = tags.get("building", "").lower()
    if btype in ("house", "detached", "garage", "shed", "hut", "kiosk"):
        return 4.5
    if btype in ("apartments", "residential", "office", "commercial", "hotel"):
        return 16.0
    if btype in ("industrial", "warehouse", "retail"):
        return 9.0
    return 10.5


def parse_osm(osm_path: Path):
    tree = ET.parse(str(osm_path))
    root = tree.getroot()

    bounds_el = root.find("bounds")
    nodes: Dict[str, Tuple[float, float]] = {}
    for el in root.findall("node"):
        nid = el.attrib.get("id")
        if nid:
            nodes[nid] = (float(el.attrib["lat"]), float(el.attrib["lon"]))

    if bounds_el is not None:
        minlat = float(bounds_el.attrib["minlat"])
        maxlat = float(bounds_el.attrib["maxlat"])
        minlon = float(bounds_el.attrib["minlon"])
        maxlon = float(bounds_el.attrib["maxlon"])
    elif nodes:
        lats = [v[0] for v in nodes.values()]
        lons = [v[1] for v in nodes.values()]
        minlat, maxlat = min(lats), max(lats)
        minlon, maxlon = min(lons), max(lons)
    else:
        raise ValueError("Файл map.osm пустой (не найдены узлы/границы).")

    ways = []
    for w in root.findall("way"):
        nd_refs = [nd.attrib["ref"] for nd in w.findall("nd") if "ref" in nd.attrib]
        tags = {t.attrib["k"]: t.attrib["v"] for t in w.findall("tag") if "k" in t.attrib and "v" in t.attrib}
        if nd_refs and tags:
            ways.append((nd_refs, tags))

    return (minlat, minlon, maxlat, maxlon), nodes, ways


def xml_esc(s: str) -> str:
    return (
        str(s)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def write_3mf(out_path: Path, meshes: List[MeshBuilder]) -> None:
    meshes = [m for m in meshes if m.tris]
    if not meshes:
        raise RuntimeError("Нет геометрии для экспорта в .3MF.")

    color_to_idx: Dict[str, int] = {}
    materials: List[Tuple[str, str]] = []
    for m in meshes:
        if m.hex_color not in color_to_idx:
            color_to_idx[m.hex_color] = len(materials)
            materials.append((f"PLA_{m.hex_color[1:]}", m.hex_color))

    mat_xml = "\n".join(
        f'        <base name="{xml_esc(name)}" displaycolor="{hex_c}FF"/>'
        for name, hex_c in materials
    )

    objs_xml = []
    part_entries = []
    for idx, m in enumerate(meshes):
        obj_id = idx + 2
        p_idx = color_to_idx[m.hex_color]
        ext_num = p_idx + 1
        verts_xml = "\n".join(
            f'          <vertex x="{v[0]:.3f}" y="{v[1]:.3f}" z="{v[2]:.3f}"/>'
            for v in m.verts
        )
        tris_xml = "\n".join(
            f'          <triangle v1="{t[0]}" v2="{t[1]}" v3="{t[2]}"/>'
            for t in m.tris
        )
        objs_xml.append(
            f'    <object id="{obj_id}" name="{xml_esc(m.name)}" type="model" pid="1" pindex="{p_idx}">\n'
            f"      <mesh>\n        <vertices>\n{verts_xml}\n        </vertices>\n"
            f"        <triangles>\n{tris_xml}\n        </triangles>\n      </mesh>\n    </object>"
        )
        part_entries.append((obj_id, m.name, ext_num))

    parent_id = len(meshes) + 2
    comp_xml = "\n".join(
        f'        <component objectid="{oid}" transform="1 0 0 0 1 0 0 0 1 0.000 0.000 0.000"/>'
        for oid, _, _ in part_entries
    )
    objs_xml.append(
        f'    <object id="{parent_id}" name="Skykontur_Map" type="model">\n'
        f"      <components>\n{comp_xml}\n      </components>\n    </object>"
    )

    model_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n'
        '  <metadata name="Application">BambuStudio-01.10.00.00</metadata>\n'
        '  <metadata name="BambuStudio:3mfVersion">1</metadata>\n'
        '  <metadata name="Title">KONTUR 3D Skykontur Map</metadata>\n'
        "  <resources>\n"
        '    <basematerials id="1">\n'
        f"{mat_xml}\n"
        "    </basematerials>\n"
        + "\n".join(objs_xml)
        + "\n  </resources>\n"
        "  <build>\n"
        f'    <item objectid="{parent_id}" transform="1 0 0 0 1 0 0 0 1 0.000 0.000 0.000"/>\n'
        "  </build>\n"
        "</model>\n"
    )

    ms_parts = "\n".join(
        f'    <part id="{oid}" subtype="normal_part">\n'
        f'      <metadata key="name" value="{xml_esc(name)}"/>\n'
        f'      <metadata key="extruder" value="{ext}"/>\n'
        f"    </part>"
        for oid, name, ext in part_entries
    )
    model_settings_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        "<config>\n"
        f'  <object id="{parent_id}">\n'
        '    <metadata key="name" value="Skykontur_Map"/>\n'
        '    <metadata key="extruder" value="1"/>\n'
        f"{ms_parts}\n"
        "  </object>\n"
        "  <plate>\n"
        '    <metadata key="plater_id" value="1"/>\n'
        "    <model_instance>\n"
        f'      <metadata key="object_id" value="{parent_id}"/>\n'
        '      <metadata key="instance_id" value="0"/>\n'
        "    </model_instance>\n"
        "  </plate>\n"
        "</config>\n"
    )

    project_settings = json.dumps(
        {
            "filament_type": ["PLA" for _ in materials],
            "filament_colour": [hex_c for _, hex_c in materials],
            "wall_generator": "arachne",
            "layer_height": "0.16",
            "initial_layer_print_height": "0.2",
        },
        indent=2,
    )

    content_types = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n'
        '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n'
        '  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n'
        '  <Default Extension="config" ContentType="application/octet-stream"/>\n'
        "</Types>\n"
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
        '  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n'
        "</Relationships>\n"
    )

    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("3D/3dmodel.model", model_xml)
        zf.writestr("Metadata/model_settings.config", model_settings_xml)
        zf.writestr("Metadata/project_settings.config", project_settings)


def build_map_from_osm(
    osm_path: Path,
    out_path: Path,
    size_mm: float = 150.0,
    scheme_name: str = "color4",
    base_mm: float = 2.4,
    frame_w: float = 4.0,
    frame_h: float = 4.5,
) -> dict:
    bounds, nodes, ways = parse_osm(osm_path)
    minlat, minlon, maxlat, maxlon = bounds
    colors = SCHEMES.get(scheme_name, SCHEMES["color4"])

    inner_min = frame_w
    inner_max = size_mm - frame_w
    inner_span = inner_max - inner_min
    lat_span = max(1e-6, maxlat - minlat)
    lon_span = max(1e-6, maxlon - minlon)

    mid_lat = 0.5 * (minlat + maxlat)
    area_m_y = lat_span * 111320.0
    area_m_x = lon_span * 111320.0 * max(0.15, math.cos(math.radians(mid_lat)))
    scale_mm_per_m = inner_span / max(area_m_x, area_m_y, 1.0)

    def project(lat: float, lon: float) -> Point2:
        x = inner_min + ((lon - minlon) / lon_span) * inner_span
        y = inner_min + ((lat - minlat) / lat_span) * inner_span
        return (x, y)

    m_base = MeshBuilder("Map_Base_Frame", colors["base"])
    m_water = MeshBuilder("Map_Water", colors["water"])
    m_green = MeshBuilder("Map_Green", colors["green"])
    m_roads = MeshBuilder("Map_Roads", colors["roads"])
    m_bldg = MeshBuilder("Map_Buildings", colors["buildings"])

    # Solid base plate + raised outer frame
    m_base.add_box(0.0, 0.0, 0.0, size_mm, size_mm, base_mm)
    m_base.add_box(0.0, 0.0, base_mm, size_mm, frame_w, base_mm + frame_h)
    m_base.add_box(0.0, size_mm - frame_w, base_mm, size_mm, size_mm, base_mm + frame_h)
    m_base.add_box(0.0, frame_w, base_mm, frame_w, size_mm - frame_w, base_mm + frame_h)
    m_base.add_box(size_mm - frame_w, frame_w, base_mm, size_mm, size_mm - frame_w, base_mm + frame_h)

    counts = {"buildings": 0, "roads": 0, "water": 0, "green": 0}

    WATER_LANDUSE = {"reservoir", "basin"}
    GREEN_LEISURE = {"park", "garden", "playground", "pitch", "nature_reserve"}
    GREEN_LANDUSE = {"forest", "grass", "meadow", "recreation_ground", "village_green", "orchard"}
    GREEN_NATURAL = {"wood", "grassland", "scrub", "heath"}
    ROAD_WIDTHS_MM = {
        "motorway": 1.35,
        "trunk": 1.25,
        "primary": 1.15,
        "secondary": 0.95,
        "tertiary": 0.80,
        "residential": 0.62,
        "unclassified": 0.60,
        "service": 0.45,
        "pedestrian": 0.50,
    }

    for nd_refs, tags in ways:
        pts = [project(*nodes[r]) for r in nd_refs if r in nodes]
        if len(pts) < 2:
            continue
        is_closed = len(nd_refs) >= 4 and nd_refs[0] == nd_refs[-1]

        # 1. Buildings (3D extruded prisms)
        if "building" in tags and is_closed:
            clipped = clip_polygon_rect(pts, inner_min, inner_min, inner_max, inner_max)
            if len(clipped) >= 3 and abs(signed_area(clipped)) > 0.25:
                h_m = parse_height_m(tags)
                # Exaggerate building height subtly for crisp tactile 3D relief (1.4..9.5 mm)
                h_mm = max(1.4, min(9.5, h_m * scale_mm_per_m * 1.45))
                m_bldg.add_extruded_polygon(clipped, base_mm, base_mm + h_mm)
                counts["buildings"] += 1
            continue

        # 2. Water polygons & rivers
        is_water_poly = (
            tags.get("natural") == "water"
            or tags.get("waterway") in ("riverbank", "dock")
            or tags.get("landuse") in WATER_LANDUSE
        )
        if is_water_poly and is_closed:
            clipped = clip_polygon_rect(pts, inner_min, inner_min, inner_max, inner_max)
            if len(clipped) >= 3 and abs(signed_area(clipped)) > 0.35:
                m_water.add_extruded_polygon(clipped, base_mm, base_mm + 0.45)
                counts["water"] += 1
            continue

        if tags.get("waterway") in ("river", "canal", "stream"):
            rw = 1.6 if tags.get("waterway") == "river" else 0.75
            m_water.add_polyline_ribbon(pts, rw * 0.5, base_mm, base_mm + 0.45, inner_min, inner_max)
            counts["water"] += 1
            continue

        # 3. Parks / greenery polygons
        is_green = (
            tags.get("leisure") in GREEN_LEISURE
            or tags.get("landuse") in GREEN_LANDUSE
            or tags.get("natural") in GREEN_NATURAL
        )
        if is_green and is_closed:
            clipped = clip_polygon_rect(pts, inner_min, inner_min, inner_max, inner_max)
            if len(clipped) >= 3 and abs(signed_area(clipped)) > 0.5:
                m_green.add_extruded_polygon(clipped, base_mm, base_mm + 0.55)
                counts["green"] += 1
            continue

        # 4. Roads
        hw = tags.get("highway", "")
        if hw in ROAD_WIDTHS_MM:
            w_mm = ROAD_WIDTHS_MM[hw]
            m_roads.add_polyline_ribbon(pts, w_mm * 0.5, base_mm, base_mm + 0.85, inner_min, inner_max)
            counts["roads"] += 1

    write_3mf(out_path, [m_base, m_water, m_green, m_roads, m_bldg])
    return counts


def main() -> None:
    script_dir = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description="KONTUR 3D Skykontur: конвертер map.osm -> многоцветный map.3mf")
    parser.add_argument("osm", nargs="?", default=str(script_dir / "map.osm"), help="Путь к map.osm (по умолчанию рядом со скриптом)")
    parser.add_argument("-o", "--out", default=None, help="Путь для сохранения .3mf (по умолчанию map.3mf рядом с map.osm)")
    parser.add_argument("--size", type=float, default=150.0, help="Размер стороны карты в мм (120, 150, 200, 250)")
    parser.add_argument("--scheme", choices=list(SCHEMES.keys()), default="color4", help="Цветовая схема: color4 (вода+зелень+Ч/Б), bw (Ч/Б), white (Б)")
    args = parser.parse_args()

    osm_path = Path(args.osm)
    if not osm_path.is_file():
        raise SystemExit(
            f"Файл не найден: {osm_path}\n"
            f"Скачайте map.osm из заказа Telegram, положите рядом с build_map_3mf.py и запустите скрипт снова."
        )
    out_path = Path(args.out) if args.out else osm_path.with_suffix(".3mf")
    counts = build_map_from_osm(osm_path, out_path, size_mm=args.size, scheme_name=args.scheme)
    print(
        f"OK: {out_path} ({args.size:.0f}x{args.size:.0f} мм, схема={args.scheme}) | "
        f"зданий: {counts['buildings']}, дорог: {counts['roads']}, воды: {counts['water']}, парков: {counts['green']}"
    )


if __name__ == "__main__":
    main()
