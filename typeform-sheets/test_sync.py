"""Offline checks: answer formatting, row order, dedupe. No network."""
import sync
from forms import FORMS

def resp(rid, answers):
    return {"response_id": rid, "submitted_at": "2026-12-10T12:00:00Z", "answers": answers}

def test_answer_types():
    assert sync.answer_text({"type": "text", "text": "Ana"}) == "Ana"
    assert sync.answer_text({"type": "choice", "choice": {"label": "Fall"}}) == "Fall"
    assert sync.answer_text({"type": "choice", "choice": {"other": "Spring"}}) == "Spring"
    assert sync.answer_text({"type": "choices", "choices": {"labels": ["A", "B"]}}) == "A,B"
    assert sync.answer_text({"type": "boolean", "boolean": True}) == "TRUE"
    assert sync.answer_text({"type": "number", "number": 3}) == "3"
    assert sync.answer_text({"type": "file_url", "file_url": "https://x/f.jpg"}) == "https://x/f.jpg"

def test_row_order_and_file_column():
    cfg = FORMS["graduation"]
    r = resp("r1", [
        {"field": {"id": cfg["columns"][1]}, "type": "text", "text": "UCLA"},
        {"field": {"id": cfg["columns"][0]}, "type": "text", "text": "Ana Ruiz"},
        {"field": {"id": cfg["file_field"]}, "type": "file_url", "file_url": "https://x/p.jpg"},
    ])
    row = sync.build_row(cfg, sync.answers_by_field(r))
    assert len(row) == 13
    assert row[0] == "Ana Ruiz" and row[1] == "UCLA" and row[12] == "https://x/p.jpg"
    assert row[2:12] == [""] * 10

def test_skips_done(monkeypatch, tmp_path):
    monkeypatch.setattr(sync, "STATE_DIR", tmp_path)
    sync.save_state("graduation", {"last_run": "2026-12-10T00:00:00Z", "done": ["old"]})
    monkeypatch.setattr(sync, "typeform_session", lambda: None)
    monkeypatch.setattr(sync, "fetch_form_titles", lambda tf, f: {})
    monkeypatch.setattr(sync, "fetch_responses", lambda tf, f, s: [resp("old", []), resp("new", [])])
    rows = []
    monkeypatch.setattr(sync, "google_token", lambda: "t")
    monkeypatch.setattr(sync, "tab_title", lambda t, g: "Grad")
    monkeypatch.setattr(sync, "append_row", lambda t, tab, row: rows.append(row))
    monkeypatch.setattr(sync, "slack_dm", lambda u, t: None)
    assert sync.run_form("graduation", None, dry=False) == 1
    assert len(rows) == 1
    assert "new" in sync.load_state("graduation")["done"]
    # A second run sees nothing new.
    assert sync.run_form("graduation", None, dry=False) == 0
