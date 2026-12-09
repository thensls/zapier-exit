"""Offline checks. No network."""
import sync

V = lambda i, ms, name="Ana Ruiz", extras=None: {
    "id": i, "type": "video", "createdAt": ms, "spaceId": "nsls-sb",
    "testimonial": {"video_url": f"https://stream.mux.com/{i}/high.mp4",
                    "sent_by": {"name": name, "email": "a@x.org",
                                **({"userInfoExtraFields": extras} if extras else {})}}}

def test_file_name():
    assert sync.file_name({"name": "Ana Ruiz"}) == "Ana Ruiz.mp4"
    assert sync.file_name({"name": "Ana", "userInfoExtraFields": [{"value": "UCLA"}, {"value": "2026"}]}) == "Ana- UCLA,2026.mp4"
    assert sync.file_name({"name": "A/B: C"}) == "A B C.mp4"

def test_row():
    assert sync.build_row(V("t1", 0)) == ["Ana Ruiz", "a@x.org", "nsls-sb", "https://stream.mux.com/t1/high.mp4", ""]

def test_new_only_and_dedupe(monkeypatch, tmp_path):
    monkeypatch.setattr(sync, "STATE", tmp_path / "done.json")
    monkeypatch.setenv("TESTIMONIAL_API_KEYS", "k1")
    cut = 1_765_368_000_000  # 2025-12-10T12:00Z
    items = [V("new", cut + 60_000), V("old", cut - 60_000)]
    monkeypatch.setattr(sync, "fetch_videos", lambda k: items)
    monkeypatch.setattr(sync, "google_token", lambda: "t")
    monkeypatch.setattr(sync, "tab_title", lambda t: "Sheet1")
    saved, rows = [], []
    monkeypatch.setattr(sync, "save_video", lambda t, u, n: saved.append(n) or "f1")
    monkeypatch.setattr(sync, "append_row", lambda t, tab, r: rows.append(r))
    assert sync.run("2025-12-10T12:00:00Z", dry=False) == 1
    assert saved == ["Ana Ruiz.mp4"] and len(rows) == 1
    assert sync.run(None, dry=False) == 0  # second run: already done

def test_retry_once(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(sync.time, "sleep", lambda s: None)
    def dl(url):
        p = tmp_path / f"v{len(calls)}.mp4"; p.write_bytes(b"x"); return p
    def up(t, p, n):
        calls.append(n)
        if len(calls) == 1: raise RuntimeError("boom")
        return "fid"
    monkeypatch.setattr(sync, "download", dl)
    monkeypatch.setattr(sync, "drive_upload", up)
    assert sync.save_video("t", "u", "n.mp4") == "fid" and len(calls) == 2
