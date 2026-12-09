# Zapier exit

Replacements for NSLS's remaining Zapier zaps, following Andrew's Zapier Exit Plan (Oct 28, 2026).

## What runs

The live versions are Google Apps Scripts. Each one is saved in the sheet it writes to (Extensions > Apps Script), runs as that sheet's owner and logs to a "Sync log" tab.

| Apps Script project | Sheet | Replaces |
|---|---|---|
| Testimonial to Drive (Zapier replacement) | Testimonials | (SB Question) Testimonial to GDrive and BF |
| Typeform to Sheet (Zapier replacement) | Member Success Stories | Member Spotlight Form-Sheet, Graduation Form - Sheet |

`apps-script/` holds a copy of each script plus offline tests (`node apps-script/test.js`). If you change a script in the editor, copy it back here.

The Python versions in `typeform-sheets/` and `testimonial-drive/` and their GitHub workflows came first. They are kept for reference, and both workflows are disabled because they need a Google service account.

## Turning a script on

1. Open the project and go to Project Settings > Script properties. Add the keys listed at the top of its Code.gs.
2. In the editor, run `setup` once and approve the permissions. Runs every 15 minutes then start in dry-run mode and write only to "Sync log".
3. To cut over, turn off the zap and set `SINCE` to that time. Then set `DRY_RUN` to `false`.

Owner: Michael Adamian.
