#!/usr/bin/env python3
"""
Fetch SHOWROOM gift ranking snapshots for:
【WHITE SCORPION × bis】W Queen決定戦！
- Cute部門: gift_ranking/1381
- Cool部門: gift_ranking/1382

Appends snapshots into docs/data/history.json and updates docs/data/latest.json.
"""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

JST = timezone(timedelta(hours=9))

EVENT_META = {
    "title": "【WHITE SCORPION × bis】W Queen決定戦！",
    "lp_url": "https://lp.showroom-live.com/whitescorpion_bis_wqueen/",
    "start_jst": "2026-12-21T17:00:00+09:00",
    "end_jst": "2026-12-31T19:59:59+09:00",
}

# Stop automatic collection 35 minutes after event ends (allowing final settlement snapshot)
EVENT_STOP_AFTER = datetime(2026, 12, 31, 20, 35, 0, tzinfo=JST)

ENDPOINTS = {
    "cute": "https://public-api.showroom-cdn.com/gift_ranking/1381?limit=500",
    "cool": "https://public-api.showroom-cdn.com/gift_ranking/1382?limit=500",
}

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "docs" / "data"
HISTORY_PATH = DATA_DIR / "history.json"
LATEST_PATH = DATA_DIR / "latest.json"


def extract_short_name(room_name: str, url_key: str) -> str:
    """Extract concise member name like 'CHOCO' from 'CHOCO （WHITE SCORPION）'."""
    cleaned = re.sub(r"\s*[（(].*?[）)]\s*", "", room_name).strip()
    if cleaned:
        return cleaned
    if url_key:
        return url_key.split("_")[0]
    return room_name


def fetch_json(url: str, timeout: int = 20) -> dict:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "ws-bis-wqueen-tracker/1.0 (+https://lp.showroom-live.com/whitescorpion_bis_wqueen/)",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw)


def load_history() -> dict:
    if HISTORY_PATH.exists():
        with HISTORY_PATH.open("r", encoding="utf-8") as f:
            data = json.load(f)
        data.setdefault("event", EVENT_META)
        data.setdefault("members", {})
        data.setdefault("snapshots", [])
        return data
    return {
        "event": EVENT_META,
        "members": {},
        "snapshots": [],
    }


def main() -> int:
    now = datetime.now(JST)
    force = os.environ.get("FORCE_FETCH", "").lower() in ("1", "true", "yes")

    history = load_history()

    if not force and now > EVENT_STOP_AFTER:
        # Keep one final snapshot after 20:00 JST on 12/31, then stop updating
        snapshots = history.get("snapshots", [])
        if snapshots:
            last_epoch = snapshots[-1].get("epoch", 0)
            event_end_epoch = int(datetime(2026, 12, 31, 20, 0, 0, tzinfo=JST).timestamp())
            if last_epoch >= event_end_epoch:
                print(f"[{now.isoformat()}] Event finished and final snapshot already recorded. Skipping.")
                return 0

    fetched: dict[str, dict] = {}
    for div, url in ENDPOINTS.items():
        try:
            fetched[div] = fetch_json(url)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            print(f"ERROR: failed to fetch {div} ({url}): {exc}", file=sys.stderr)
            return 1

    members: dict[str, dict] = history["members"]
    snapshot_divisions: dict[str, dict] = {}
    latest_divisions: dict[str, dict] = {}

    for div in ("cute", "cool"):
        payload = fetched[div]
        ranking_list = payload.get("ranking_list", []) or []
        scores: dict[str, int] = {}
        latest_entries: list[dict] = []

        for item in ranking_list:
            room = item.get("room") or {}
            room_id = item.get("room_id") or room.get("id")
            if room_id is None:
                continue
            rid = str(room_id)
            score = int(item.get("score", 0))
            rank = int(item.get("rank", 0))
            room_name = str(room.get("name", "")).strip()
            url_key = str(room.get("url_key", "")).strip()
            image_url = str(room.get("image_url", "")).strip()
            is_live = bool(room.get("is_live", False))
            follower_num = int(room.get("follower_num", 0) or 0)

            short_name = extract_short_name(room_name, url_key)
            members[rid] = {
                "room_id": int(room_id),
                "name": room_name,
                "short_name": short_name,
                "url_key": url_key,
                "image_url": image_url,
            }

            scores[rid] = score
            latest_entries.append(
                {
                    "room_id": int(room_id),
                    "rank": rank,
                    "score": score,
                    "is_live": is_live,
                    "follower_num": follower_num,
                    "name": room_name,
                    "short_name": short_name,
                    "url_key": url_key,
                    "image_url": image_url,
                }
            )

        snapshot_divisions[div] = {
            "total": int(payload.get("total_score", sum(scores.values()))),
            "scores": scores,
        }
        latest_divisions[div] = {
            "total_score": int(payload.get("total_score", sum(scores.values()))),
            "ranking": latest_entries,
        }

    # Truncate seconds for clean ISO timestamp while keeping exact epoch
    ts_str = now.replace(microsecond=0).isoformat()
    epoch = int(now.timestamp())

    new_snapshot = {
        "ts": ts_str,
        "epoch": epoch,
        "cute": snapshot_divisions["cute"],
        "cool": snapshot_divisions["cool"],
    }

    # Avoid duplicate snapshot within 60 seconds unless forced
    snapshots = history["snapshots"]
    if snapshots and not force and abs(epoch - int(snapshots[-1].get("epoch", 0))) < 60:
        snapshots[-1] = new_snapshot
        print(f"[{ts_str}] Updated recent snapshot in-place.")
    else:
        snapshots.append(new_snapshot)
        print(f"[{ts_str}] Appended snapshot #{len(snapshots)}.")

    history["event"] = EVENT_META
    history["updated_at"] = ts_str
    history["members"] = members
    history["snapshots"] = snapshots

    latest_doc = {
        "event": EVENT_META,
        "updated_at": ts_str,
        "epoch": epoch,
        "cute": latest_divisions["cute"],
        "cool": latest_divisions["cool"],
    }

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with HISTORY_PATH.open("w", encoding="utf-8") as f:
        json.dump(history, f, ensure_ascii=False, separators=(",", ":"))
    with LATEST_PATH.open("w", encoding="utf-8") as f:
        json.dump(latest_doc, f, ensure_ascii=False, indent=2)

    print(
        f"Saved Cute total={snapshot_divisions['cute']['total']:,} "
        f"({len(snapshot_divisions['cute']['scores'])} rooms), "
        f"Cool total={snapshot_divisions['cool']['total']:,} "
        f"({len(snapshot_divisions['cool']['scores'])} rooms)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
