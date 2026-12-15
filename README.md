# Loan Tracker – phone app

Offline loan and interest tracker that runs entirely in the phone's browser.

- This repository holds **only the program files**. No data is stored here.
- All data stays in the phone's own browser storage (IndexedDB).
- The page's Content-Security-Policy sets `connect-src 'none'`, so the browser blocks any network request from the app.

Open the GitHub Pages link once on the phone, then use "Install app" / "Add to Home Screen". After that it works offline.
