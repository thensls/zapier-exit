# testimonial.to to Drive and Sheet

Replaces Zapier zap 274029472, "(SB Question) Testimonial to GDrive and BF". Despite its name, that zap has no Brandfolder step.

Every 15 minutes a GitHub Action checks testimonial.to for new video testimonials. For each new one it:

1. downloads the video and uploads it to the same shared Drive folder as `<name>- <extra answers>.mp4`, retrying once if the upload fails
2. adds a row to the same sheet: name | email | space ID | video URL

## Before it can run

- **Plan:** NSLS is on Ultimate, which includes the API.
- **Space:** each API key reads one Space. The zap's recent rows all come from the Space `submit-a-speaker-broadcast-question` ("SB Question" in the zap's name). The sheet's older rows from other Spaces (APUS, Capella, the invitation-advice question) came from zaps that are now off. Copy that one Space's key from Dashboard → ⋯ on the space card → API Key.
- **Google access:** the service account must be a Content manager on the shared drive that holds the folder, and an Editor on the sheet. It can be the same account the Typeform script uses.

## Setup

1. Put this folder in a repo under the thensls GitHub org.
2. Add two repo secrets:
   - `TESTIMONIAL_API_KEYS`
   - `GOOGLE_SERVICE_ACCOUNT_JSON`
3. Set the repo variable `TESTIMONIAL_DRY_RUN` to `true`.

## Cutover

1. **Parallel week.** Dry runs log the file each video would get and the row it would add, and change nothing. Compare the logs with what the zap writes. Check the file names closely: testimonial.to's API documentation doesn't list the extra-answer field (`userInfoExtraFields`) that the zap used in names.
2. **Switch.** Turn off the zap and note the time. Run the workflow by hand with `dry_run` off and `since` set to that time. Then set `TESTIMONIAL_DRY_RUN` to `false`.
3. **Record keeping.** `state/done.json` records which videos were handled, so nothing gets added twice.

## Local

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt pytest
.venv/bin/python -m pytest -q test_sync.py
TESTIMONIAL_API_KEYS=... .venv/bin/python sync.py --dry-run
```
