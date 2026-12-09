"""Typeform -> Google Sheet + Slack DM + Brandfolder, replacing two Zapier zaps.

Runs on a schedule (GitHub Actions, every 15 minutes). Each run asks Typeform
for responses since the last run, skips any response ID already in
state/<form>.json, and for each new one:
  1. appends a row (columns A to M) to the form's tab of the shared sheet
  2. DMs the listed Slack users a link to the sheet
  3. downloads the attached file and uploads it to Brandfolder,
     tagged with the second answer and "TypeForm"

Usage:
  python sync.py --form member_spotlight            # live
  python sync.py --form graduation --dry-run        # print only, change nothing
  python sync.py --form all --since 2026-12-10T00:00:00Z

Environment:
  TYPEFORM_TOKEN               personal access token, responses:read + forms:read
  GOOGLE_SERVICE_ACCOUNT_JSON  service account key (JSON text); the sheet must be
                               shared with its email as an Editor
  SLACK_BOT_TOKEN              bot with chat:write and im:write
  BRANDFOLDER_API_KEY
"""

import argparse
import json
import logging
import mimetypes
import os
import re
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

from forms import BRANDFOLDER_KEY, BRANDFOLDER_SECTION, FORMS, SPREADSHEET_ID

log = logging.getLogger("typeform-sheets")
STATE_DIR = Path(__file__).parent / "state"
TYPEFORM = "https://api.typeform.com"
SHEETS = "https://sheets.googleapis.com/v4/spreadsheets"
BRANDFOLDER = "https://brandfolder.com/api/v4"


# ── Typeform ────────────────────────────────────────────────────────────────

def typeform_session() -> requests.Session:
    s = requests.Session()
    s.headers["Authorization"] = f"Bearer {os.environ['TYPEFORM_TOKEN']}"
    return s


def fetch_form_titles(tf: requests.Session, form_id: str) -> dict:
    """Field ID -> question title, for the Brandfolder description."""
    r = tf.get(f"{TYPEFORM}/forms/{form_id}", timeout=30)
    r.raise_for_status()
    titles = {}

    def walk(fields):
        for f in fields or []:
            titles[f["id"]] = re.sub(r"\s+", " ", f.get("title", "")).strip()
            walk((f.get("properties") or {}).get("fields"))

    walk(r.json().get("fields"))
    return titles


def fetch_responses(tf: requests.Session, form_id: str, since: str) -> list:
    """All completed responses submitted after `since`, oldest first."""
    out, before = [], None
    while True:
        params = {"since": since, "page_size": 1000, "completed": "true"}
        if before:
            params["before"] = before
        r = tf.get(f"{TYPEFORM}/forms/{form_id}/responses", params=params, timeout=60)
        r.raise_for_status()
        items = r.json().get("items", [])
        out.extend(items)
        if len(items) < 1000:
            break
        before = items[-1]["token"]
    out.sort(key=lambda i: i.get("submitted_at", ""))
    return out


def answer_text(a: dict) -> str:
    """Turn one Typeform answer into the plain text Zapier wrote to the sheet."""
    t = a.get("type")
    if t == "choice":
        c = a.get("choice") or {}
        return c.get("label") or c.get("other") or ""
    if t == "choices":
        c = a.get("choices") or {}
        return ",".join((c.get("labels") or []) + ([c["other"]] if c.get("other") else []))
    if t == "boolean":
        return "TRUE" if a.get("boolean") else "FALSE"
    if t in ("text", "email", "url", "file_url", "date", "phone_number", "number"):
        return str(a.get(t, ""))
    for k, v in a.items():  # any newer answer type
        if k not in ("field", "type"):
            return v if isinstance(v, str) else json.dumps(v)
    return ""


def answers_by_field(resp: dict) -> dict:
    return {a["field"]["id"]: answer_text(a) for a in resp.get("answers") or []}


# ── Google Sheets ───────────────────────────────────────────────────────────

def google_token() -> str:
    from google.oauth2 import service_account
    from google.auth.transport.requests import Request

    info = json.loads(os.environ["GOOGLE_SERVICE_ACCOUNT_JSON"])
    creds = service_account.Credentials.from_service_account_info(
        info, scopes=["https://www.googleapis.com/auth/spreadsheets"]
    )
    creds.refresh(Request())
    return creds.token


def tab_title(token: str, gid: int) -> str:
    r = requests.get(
        f"{SHEETS}/{SPREADSHEET_ID}",
        params={"fields": "sheets.properties(sheetId,title)"},
        headers={"Authorization": f"Bearer {token}"},
        timeout=30,
    )
    r.raise_for_status()
    for s in r.json()["sheets"]:
        if s["properties"]["sheetId"] == gid:
            return s["properties"]["title"]
    raise RuntimeError(f"No tab with gid {gid} in the sheet")


def append_row(token: str, tab: str, row: list):
    rng = f"'{tab.replace(chr(39), chr(39) * 2)}'!A:M"
    r = requests.post(
        f"{SHEETS}/{SPREADSHEET_ID}/values/{requests.utils.quote(rng, safe='')}:append",
        params={"valueInputOption": "USER_ENTERED", "insertDataOption": "INSERT_ROWS"},
        headers={"Authorization": f"Bearer {token}"},
        json={"values": [row]},
        timeout=30,
    )
    r.raise_for_status()


# ── Slack ───────────────────────────────────────────────────────────────────

def slack_dm(users: list, text: str):
    for user in users:
        r = requests.post(
            "https://slack.com/api/chat.postMessage",
            headers={"Authorization": f"Bearer {os.environ['SLACK_BOT_TOKEN']}"},
            json={"channel": user, "text": text, "unfurl_links": False},
            timeout=30,
        )
        body = r.json()
        if not body.get("ok"):
            log.warning("Slack DM to %s failed: %s", user, body.get("error"))


# ── Brandfolder (v4: object-shaped `data`, three-step upload) ───────────────

def brandfolder_upload(tf: requests.Session, file_url: str, name: str,
                       filename_stem: str, description: str, tags: list) -> str:
    bf = requests.Session()
    bf.headers.update({"Authorization": f"Bearer {os.environ['BRANDFOLDER_API_KEY']}",
                       "Accept": "application/json"})

    # Typeform file URLs need the Typeform token to download.
    with tf.get(file_url, stream=True, timeout=120) as r:
        r.raise_for_status()
        ext = Path(file_url.split("?")[0]).suffix
        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as fh:
            for chunk in r.iter_content(1 << 20):
                fh.write(chunk)
            local = Path(fh.name)

    try:
        up = bf.get(f"{BRANDFOLDER}/upload_requests", params={"brandfolder_key": BRANDFOLDER_KEY}, timeout=30)
        up.raise_for_status()
        up = up.json()
        mime = mimetypes.guess_type(local.name)[0] or "application/octet-stream"
        with open(local, "rb") as fh:
            requests.put(up["upload_url"], data=fh, headers={"Content-Type": mime}, timeout=300).raise_for_status()
    finally:
        local.unlink(missing_ok=True)

    payload = {
        "data": {"attributes": [{
            "name": name,
            "description": description,
            "attachments": [{"url": up["object_url"], "filename": filename_stem + ext}],
        }]},
        "section_key": BRANDFOLDER_SECTION,
    }
    r = bf.post(f"{BRANDFOLDER}/brandfolders/{BRANDFOLDER_KEY}/assets", json=payload, timeout=60)
    r.raise_for_status()
    asset_id = r.json()["data"][0]["id"]

    tag_payload = {"data": {"attributes": [{"name": t} for t in tags if t]}}
    r = bf.post(f"{BRANDFOLDER}/assets/{asset_id}/tags", json=tag_payload, timeout=30)
    if not r.ok:
        log.warning("Tagging asset %s failed: HTTP %s %s", asset_id, r.status_code, r.text[:200])
    return asset_id


# ── Run one form ────────────────────────────────────────────────────────────

def load_state(key: str) -> dict:
    p = STATE_DIR / f"{key}.json"
    return json.loads(p.read_text()) if p.exists() else {"last_run": None, "done": []}


def save_state(key: str, state: dict):
    STATE_DIR.mkdir(exist_ok=True)
    state["done"] = state["done"][-2000:]
    (STATE_DIR / f"{key}.json").write_text(json.dumps(state, indent=1) + "\n")


def build_row(cfg: dict, ans: dict) -> list:
    return [ans.get(f, "") for f in cfg["columns"]] + [ans.get(cfg["file_field"], "")]


def describe(titles: dict, ans: dict) -> str:
    """Stand-in for Zapier's "all responses" field."""
    return "\n".join(f"{titles.get(f, f)}: {v}" for f, v in ans.items() if v)


def run_form(key: str, since_arg: str | None, dry: bool) -> int:
    cfg = FORMS[key]
    state = load_state(key)
    started = datetime.now(timezone.utc)
    # Overlap the window by 10 minutes; the done list stops double posts.
    since = since_arg or state["last_run"]
    if not since and dry:
        since = (started - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    if not since:
        raise SystemExit(f"{key}: first run needs --since (the cutover time, ISO 8601)")
    since_dt = datetime.fromisoformat(since.replace("Z", "+00:00")) - timedelta(minutes=10)
    since = since_dt.strftime("%Y-%m-%dT%H:%M:%SZ")

    tf = typeform_session()
    titles = fetch_form_titles(tf, cfg["form_id"])
    new = [r for r in fetch_responses(tf, cfg["form_id"], since) if r["response_id"] not in state["done"]]
    log.info("%s: %d new response(s) since %s", key, len(new), since)
    if not new:
        if not dry:
            state["last_run"] = started.strftime("%Y-%m-%dT%H:%M:%SZ")
            save_state(key, state)
        return 0

    token = tab = None
    if not dry:
        token = google_token()
        tab = tab_title(token, cfg["worksheet_gid"])
    link = f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit#gid={cfg['worksheet_gid']}"

    for resp in new:
        ans = answers_by_field(resp)
        row = build_row(cfg, ans)
        first, second = ans.get(cfg["name_field"], ""), ans.get(cfg["tag_field"], "")
        file_url = ans.get(cfg["file_field"], "")
        if dry:
            log.info("[dry run] %s row: %s", resp["response_id"], row)
            log.info("[dry run] would DM %s and upload %s as %r", cfg["slack_users"],
                     file_url or "(no file)", f"{first} - {second}")
            continue

        append_row(token, tab, row)
        state["done"].append(resp["response_id"])
        save_state(key, state)  # saved per row, so a later failure never re-adds this one
        slack_dm(cfg["slack_users"], f"New line added to sheet: {link}")
        if file_url:
            try:
                asset = brandfolder_upload(tf, file_url, f"{first} - {second}",
                                           first.replace(".", ""), describe(titles, ans),
                                           [second, "TypeForm"])
                log.info("%s: row added, Brandfolder asset %s", resp["response_id"], asset)
            except Exception as e:  # the row is in; flag the upload for a manual retry
                log.error("%s: row added but Brandfolder upload failed: %s", resp["response_id"], e)
                slack_dm(cfg["slack_users"][:1],
                         f"Brandfolder upload failed for {first} - {second} ({key}); "
                         f"the sheet row is in. File: {file_url}")

    if not dry:
        state["last_run"] = started.strftime("%Y-%m-%dT%H:%M:%SZ")
        save_state(key, state)
    return len(new)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--form", required=True, choices=[*FORMS, "all"])
    p.add_argument("--since", help="ISO 8601 start time; needed on the first run")
    p.add_argument("--dry-run", action="store_true")
    a = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    for key in (FORMS if a.form == "all" else [a.form]):
        run_form(key, a.since, a.dry_run)


if __name__ == "__main__":
    sys.exit(main())
