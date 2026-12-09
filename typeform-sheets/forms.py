"""Form settings copied from the two Zapier zaps on Dec 9, 2026.

Member Spotlight Form-Sheet (zap 264754357) and Graduation Form - Sheet
(zap 264742743). Each one: new Typeform entry -> add a row to a tab of the
same Google Sheet -> Slack DM -> upload the attached file to Brandfolder,
then tag it with the second answer and "TypeForm".
"""

SPREADSHEET_ID = "1Oa11zGpEgC8V9_Ni1VM6b7ojP2A72-27A3hvjevRyzQ"
BRANDFOLDER_KEY = "g73gf4wg47c997btgp7wft2h"
BRANDFOLDER_SECTION = "74fwc8kfcz8v6gph43qmr7"

FORMS = {
    "member_spotlight": {
        "form_id": "eV3jqENW",
        "worksheet_gid": 1306954470,
        # Columns A to L, in order: Typeform field IDs.
        "columns": [
            "e07jy3O1QKWy", "7iqxCPKtbhMl", "zasAKKY1el6T", "DPOS9pW63VZN",
            "DUGkN54T6bN3", "XnoJE68vtNXT", "M5QQV4WMEPyr", "7odg9Cl9HNhe",
            "pZMSRB56sai6", "jetJ9nels7FM", "kIrRKJT0a62n", "TbUMvTIp8fF3",
        ],
        # Column M: the uploaded file's URL. Also the Brandfolder attachment.
        "file_field": "wUmtbQqQDTJ7",
        # Asset name is "<first> - <second>"; the second answer is also a tag.
        "name_field": "e07jy3O1QKWy",
        "tag_field": "7iqxCPKtbhMl",
        "slack_users": ["U05PM53KJ3T", "U054EF5JEDV"],
    },
    "graduation": {
        "form_id": "rTmZ8Q0A",
        "worksheet_gid": 1718334011,
        "columns": [
            "Rgoq9aPCwJIC", "pnfHJ2UvVY30", "2qLSiurW1fg9", "PzKRFdZaQZwL",
            "VjtTYF6WKhVW", "UpT1sHDBrTde", "GnjXAP1T73fv", "Pz6GTVqwmPVE",
            "ZF6nGK4rGaOR", "Hc0eW0cptm5C", "PNluecobFb4d", "tl9APpQfMpzu",
        ],
        "file_field": "6FhSATCPnAgn",
        "name_field": "Rgoq9aPCwJIC",
        "tag_field": "pnfHJ2UvVY30",
        "slack_users": ["U054EF5JEDV"],
    },
}
