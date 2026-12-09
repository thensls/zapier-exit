# Typeform to Sheets

Replaces two Zapier zaps: Member Spotlight Form-Sheet (264754357) and
Graduation Form - Sheet (264742743).

Every 15 minutes a GitHub Action checks both Typeforms for new responses. For each one it:

1. adds a row (columns A to M) to the form's tab in the shared sheet
2. DMs the same Slack people the zap did
3. uploads the attached file to the same Brandfolder section, with the same name and tags

`forms.py` holds the field-to-column map copied from the zaps on Dec 9, 2026.

## Setup

1. Put this folder in a repo under the thensls GitHub org.
2. Add four repo secrets:
   - `TYPEFORM_TOKEN`: a Typeform personal token with `responses:read` and `forms:read`
   - `GOOGLE_SERVICE_ACCOUNT_JSON`: a service account key. Share the sheet with the account's email as an Editor.
   - `SLACK_BOT_TOKEN`: a bot with `chat:write` and `im:write`
   - `BRANDFOLDER_API_KEY`
3. Set the repo variable `TYPEFORM_DRY_RUN` to `true`.

## Cutover

1. **Parallel week.** With `TYPEFORM_DRY_RUN=true`, each run logs the rows it would add and changes nothing. Compare the logs with the rows Zapier adds.
2. **Switch.** Turn off both zaps and note the time. Run the workflow by hand with `dry_run` off and `since` set to that time. Then set `TYPEFORM_DRY_RUN` to `false`.
3. **Record keeping.** The `state/` files record which responses were handled, so nothing gets added twice.

## Local

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt pytest
.venv/bin/python -m pytest -q test_sync.py
TYPEFORM_TOKEN=... .venv/bin/python sync.py --form all --dry-run
```
