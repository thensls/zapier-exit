"""testimonial.to video -> Google Drive + Google Sheet, replacing Zapier zap
274029472 "(SB Question) Testimonial to GDrive and BF".

The zap, as read on Dec 9, 2026:
  new video testimonial -> wait 30 s -> download the video -> upload it to a
  shared Drive folder as "<name>- <extra field answers>.mp4" (one retry on
  error) -> add a row: name | email | space ID | video URL | (blank)
It has no Brandfolder step despite the name.

This script polls GET https://api.testimonial.to/v1/testimonials?type=video
(newest first, no pagination; videos appear only once processing is done, so
no wait is needed), skips IDs already in state/done.json, and does the same
upload and row for each new one.

Usage:
  python sync.py --dry-run                       # print only
  python sync.py --since 2026-12-10T15:00:00Z    # first live run
  python sync.py                                 # later runs use the saved state

Environment:
  TESTIMONIAL_API_KEYS         Space API key(s), comma-separated (one key per Space)
  GOOGLE_SERVICE_ACCOUNT_JSON  service account key (JSON text). The account must be
                               a Content manager on the shared drive and an Editor
                               on the sheet.
"""

import argparse
import json
import logging
import os
import re
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

import requests

log = logging.getLogger("testimonial-drive")

DRIVE_FOLDER = "1LfP07m5Xz79r_Y3MUq1mmPMLd-nfwI35"   # in shared drive 0AOPUFqWCNalxUk9PVA
SPREADSHEET_ID = "1m8Xm-dTHviI3mqndtzDrfikzxpKAXR-1dhwrDM9lNzs"
WORKSHEET_GID = 0
API = "https://api.testimonial.to/v1"
STATE = Path(__file__).parent / "state" / "done.json"
FETCH_LIMIT = 50


# ── testimonial.to ──────────────────────────────────────────────────────────

def fetch_videos(api_key: str) -> list:
    r = requests.get(f"{API}/testimonials", params={"type": "video", "limit": FETCH_LIMIT},
                     headers={"Authorization": f"Bearer {api_key}"}, timeout=60)
    r.raise_for_status()
    return r.json()


def created_at(item: dict) -> datetime:
    v = item.get("createdAt")
    if isinstance(v, (int, float)):
        return datetime.fromtimestamp(v / 1000, timezone.utc)
    return datetime.fromisoformat(str(v).replace("Z", "+00:00"))


def item_id(item: dict) -> str:
    # The docs list `id`; fall back to space + time + video URL if it is missing.
    return str(item.get("id") or f"{item.get('spaceId')}|{item.get('createdAt')}|"
               f"{(item.get('testimonial') or {}).get('video_url')}")


def file_name(sent_by: dict) -> str:
    """Zapier's name: "<name>- <extra field values>". The extra fields are the
    custom questions on the Space's form; Zapier joined their values with commas."""
    extras = [str(f.get("value", "")).strip() for f in sent_by.get("userInfoExtraFields") or []
              if isinstance(f, dict) and str(f.get("value", "")).strip()]
    name = f"{sent_by.get('name', 'Unknown')}- {','.join(extras)}" if extras else sent_by.get("name", "Unknown")
    return re.sub(r"\s+", " ", re.sub(r'[\\/:*?"<>|]+', " ", name)).strip() + ".mp4"


# ── Google ──────────────────────────────────────────────────────────────────

def google_token() -> str:
    from google.auth.transport.requests import Request
    from google.oauth2 import service_account

    creds = service_account.Credentials.from_service_account_info(
        json.loads(os.environ["GOOGLE_SERVICE_ACCOUNT_JSON"]),
        scopes=["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/spreadsheets"],
    )
    creds.refresh(Request())
    return creds.token


def download(url: str) -> Path:
    with requests.get(url, stream=True, timeout=300) as r:
        r.raise_for_status()
        with tempfile.NamedTemporaryFile(delete=False, suffix=".mp4") as fh:
            for chunk in r.iter_content(1 << 20):
                fh.write(chunk)
            return Path(fh.name)


def drive_upload(token: str, path: Path, name: str) -> str:
    """Resumable upload into the shared-drive folder. Returns the file ID."""
    start = requests.post(
        "https://www.googleapis.com/upload/drive/v3/files",
        params={"uploadType": "resumable", "supportsAllDrives": "true"},
        headers={"Authorization": f"Bearer {token}", "X-Upload-Content-Type": "video/mp4"},
        json={"name": name, "parents": [DRIVE_FOLDER], "mimeType": "video/mp4"},
        timeout=60,
    )
    start.raise_for_status()
    with open(path, "rb") as fh:
        r = requests.put(start.headers["Location"], data=fh,
                         headers={"Content-Type": "video/mp4"}, timeout=1800)
    r.raise_for_status()
    return r.json()["id"]


def save_video(token: str, url: str, name: str) -> str:
    """Download and upload, with one retry like the zap's error branch."""
    for attempt in (1, 2):
        path = None
        try:
            path = download(url)
            return drive_upload(token, path, name)
        except Exception as e:
            if attempt == 2:
                raise
            log.warning("Upload of %s failed (%s); retrying once", name, e)
            time.sleep(6)
        finally:
            if path:
                path.unlink(missing_ok=True)


def tab_title(token: str) -> str:
    r = requests.get(f"https://sheets.googleapis.com/v4/spreadsheets/{SPREADSHEET_ID}",
                     params={"fields": "sheets.properties(sheetId,title)"},
                     headers={"Authorization": f"Bearer {token}"}, timeout=30)
    r.raise_for_status()
    for s in r.json()["sheets"]:
        if s["properties"]["sheetId"] == WORKSHEET_GID:
            return s["properties"]["title"]
    raise RuntimeError(f"No tab with gid {WORKSHEET_GID}")


def append_row(token: str, tab: str, row: list):
    rng = f"'{tab.replace(chr(39), chr(39) * 2)}'!A:E"
    r = requests.post(
        f"https://sheets.googleapis.com/v4/spreadsheets/{SPREADSHEET_ID}/values/"
        f"{requests.utils.quote(rng, safe='')}:append",
        params={"valueInputOption": "RAW", "insertDataOption": "INSERT_ROWS"},
        headers={"Authorization": f"Bearer {token}"}, json={"values": [row]}, timeout=30)
    r.raise_for_status()


def build_row(item: dict) -> list:
    t = item.get("testimonial") or {}
    sb = t.get("sent_by") or {}
    return [sb.get("name", ""), sb.get("email", ""), item.get("spaceId", ""), t.get("video_url", ""), ""]


# ── Run ─────────────────────────────────────────────────────────────────────

def load_state() -> dict:
    return json.loads(STATE.read_text()) if STATE.exists() else {"since": None, "done": []}


def save_state(state: dict):
    STATE.parent.mkdir(exist_ok=True)
    state["done"] = state["done"][-5000:]
    STATE.write_text(json.dumps(state, indent=1) + "\n")


def run(since_arg: str | None, dry: bool) -> int:
    state = load_state()
    if since_arg:
        state["since"] = since_arg
    if not state["since"]:
        if not dry:
            raise SystemExit("First live run needs --since (the time the zap was turned off)")
        state["since"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT00:00:00Z")
    since = datetime.fromisoformat(state["since"].replace("Z", "+00:00"))

    keys = [k.strip() for k in os.environ["TESTIMONIAL_API_KEYS"].split(",") if k.strip()]
    new = []
    for key in keys:
        items = fetch_videos(key)
        if len(items) >= FETCH_LIMIT and min(map(created_at, items)) > since:
            log.warning("Got %d videos, the fetch limit; older new ones could be missed. "
                        "Run more often or raise FETCH_LIMIT.", len(items))
        new += [i for i in items if created_at(i) > since and item_id(i) not in state["done"]]
    new.sort(key=created_at)
    log.info("%d new video testimonial(s) since %s", len(new), state["since"])

    token = tab = None
    if new and not dry:
        token = google_token()
        tab = tab_title(token)

    for item in new:
        t = item.get("testimonial") or {}
        name = file_name(t.get("sent_by") or {})
        row = build_row(item)
        if dry:
            log.info("[dry run] would save %r from %s and add row %s", name, t.get("video_url"), row)
            continue
        file_id = save_video(token, t["video_url"], name)
        append_row(token, tab, row)
        state["done"].append(item_id(item))
        save_state(state)  # per item, so a later failure never repeats this one
        log.info("Saved %r (Drive file %s) and added the row", name, file_id)

    if not dry:
        save_state(state)
    return len(new)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--since", help="ISO 8601; only testimonials created after this. Needed on the first live run.")
    p.add_argument("--dry-run", action="store_true")
    a = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    run(a.since, a.dry_run)


if __name__ == "__main__":
    sys.exit(main())
