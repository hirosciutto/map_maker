#!/usr/bin/env python3
from __future__ import annotations

import argparse
import re
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from io import BytesIO
from pathlib import Path

import numpy as np
import requests
from PIL import Image


WMS_URL = "https://wms.gebco.net/mapserv"
BOUNDS = (-75.0, 58.0, -10.0, 85.0)
WIDTH = 260
HEIGHT = 108
DATA = Path("/tmp/blockland_geo/gebco")
OUTPUT = DATA / "gebco_2026_greenland_025deg.npz"
THREAD_LOCAL = threading.local()


def session() -> requests.Session:
    current = getattr(THREAD_LOCAL, "session", None)
    if current is None:
        current = requests.Session()
        current.headers["User-Agent"] = "BlocklandMapMaker/1.0 (GEBCO-derived map generation)"
        THREAD_LOCAL.session = current
    return current


def wms_params(layer: str) -> dict[str, str | int]:
    west, south, east, north = BOUNDS
    return {
        "SERVICE": "WMS",
        "VERSION": "1.3.0",
        "REQUEST": "GetMap",
        "CRS": "EPSG:4326",
        "BBOX": f"{south},{west},{north},{east}",
        "WIDTH": WIDTH,
        "HEIGHT": HEIGHT,
        "LAYERS": layer,
        "STYLES": "",
        "FORMAT": "image/png",
    }


def fetch_rendered_layer(layer: str) -> np.ndarray:
    response = requests.get(WMS_URL, params=wms_params(layer), timeout=90)
    response.raise_for_status()
    return np.array(Image.open(BytesIO(response.content)).convert("RGB"))


def fetch_values(x: int, y: int) -> tuple[int, int, float, float]:
    params = wms_params("GEBCO_LATEST_2,GEBCO_LATEST_2_sub_ice_topo")
    west, south, east, north = BOUNDS
    longitude = west + (x + 0.5) * ((east - west) / WIDTH)
    latitude = north - (y + 0.5) * ((north - south) / HEIGHT)
    half_width = 0.5
    half_height = 0.5
    params.update(
        {
            "REQUEST": "GetFeatureInfo",
            "BBOX": f"{latitude - half_height},{longitude - half_width},{latitude + half_height},{longitude + half_width}",
            "WIDTH": 256,
            "HEIGHT": 256,
            "QUERY_LAYERS": "GEBCO_LATEST_2,GEBCO_LATEST_2_sub_ice_topo",
            "I": 128,
            "J": 128,
            "INFO_FORMAT": "text/plain",
        }
    )
    last_error: Exception | None = None
    for _ in range(5):
        try:
            response = session().get(WMS_URL, params=params, timeout=45)
            response.raise_for_status()
            values = {
                layer: float(value)
                for layer, value in re.findall(
                    r"Layer '([^']+)'[\s\S]*?value_list = '(-?[0-9.]+)'",
                    response.text,
                )
            }
            return (
                x,
                y,
                values.get("GEBCO_LATEST_2", np.nan),
                values.get("GEBCO_LATEST_2_sub_ice_topo", np.nan),
            )
        except (ValueError, requests.RequestException) as error:
            last_error = error
    raise RuntimeError(f"GEBCO GetFeatureInfo failed at ({x}, {y})") from last_error


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workers", type=int, default=24)
    parser.add_argument("--direct", action="store_true")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()

    surface_render = fetch_rendered_layer("GEBCO_LATEST_2")
    bed_render = fetch_rendered_layer("GEBCO_LATEST_2_sub_ice_topo")
    changed = np.any(surface_render != bed_render, axis=2)
    surface_representatives: dict[tuple[int, int, int], tuple[int, int]] = {}
    bed_representatives: dict[tuple[int, int, int], tuple[int, int]] = {}
    for y, x in np.argwhere(changed):
        surface_representatives.setdefault(tuple(int(value) for value in surface_render[y, x]), (int(x), int(y)))
        bed_representatives.setdefault(tuple(int(value) for value in bed_render[y, x]), (int(x), int(y)))
    targets = (
        [(int(x), int(y)) for y, x in np.argwhere(changed)]
        if args.direct
        else sorted(set(surface_representatives.values()) | set(bed_representatives.values()))
    )
    surface = np.full((HEIGHT, WIDTH), np.nan, dtype=np.float32)
    bed = np.full((HEIGHT, WIDTH), np.nan, dtype=np.float32)
    queried: dict[tuple[int, int], tuple[float, float]] = {}

    with ThreadPoolExecutor(max_workers=args.workers) as executor:
        futures = [executor.submit(fetch_values, x, y) for x, y in targets]
        for index, future in enumerate(as_completed(futures), start=1):
            x, y, surface_value, bed_value = future.result()
            queried[(x, y)] = (surface_value, bed_value)
            if args.direct:
                surface[y, x] = surface_value
                bed[y, x] = bed_value
            if index % 500 == 0 or index == len(futures):
                print(f"GEBCO Greenland: {index}/{len(futures)}", flush=True)

    if not args.direct:
        surface_values = {
            color: queried[position][0]
            for color, position in surface_representatives.items()
            if np.isfinite(queried[position][0])
        }
        bed_values = {
            color: queried[position][1]
            for color, position in bed_representatives.items()
            if np.isfinite(queried[position][1])
        }
        for y, x in np.argwhere(changed):
            surface[y, x] = surface_values.get(tuple(int(value) for value in surface_render[y, x]), np.nan)
            bed[y, x] = bed_values.get(tuple(int(value) for value in bed_render[y, x]), np.nan)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        args.output,
        surface=surface,
        bed=bed,
        changed=changed,
        bounds=np.array(BOUNDS, dtype=np.float64),
        source=np.array("GEBCO_2026 WMS GEBCO_LATEST_2 / GEBCO_LATEST_2_sub_ice_topo"),
        accessed=np.array("2026-07-17"),
    )
    print(args.output)


if __name__ == "__main__":
    main()
