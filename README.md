# Zapier exit

These scripts replace NSLS's remaining Zapier zaps, following Andrew's Zapier Exit Plan from Oct 28, 2026. Each one runs on a schedule as a GitHub Action in this repo.

| Folder | Replaces | Secrets |
|---|---|---|
| `typeform-sheets/` | Member Spotlight Form-Sheet, Graduation Form - Sheet | `TYPEFORM_TOKEN`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `SLACK_BOT_TOKEN`, `BRANDFOLDER_API_KEY` |
| `testimonial-drive/` | (SB Question) Testimonial to GDrive and BF | `TESTIMONIAL_API_KEYS`, `GOOGLE_SERVICE_ACCOUNT_JSON` |

Each folder's README covers its setup and cutover.

Each script starts in dry-run mode. Repo variables `TYPEFORM_DRY_RUN` and `TESTIMONIAL_DRY_RUN` are set to `true`, so the scripts only log what they would do. Until its secrets are added, each workflow skips itself.

Owner: Michael Adamian.
