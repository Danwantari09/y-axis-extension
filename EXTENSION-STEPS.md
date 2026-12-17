# Y-Axis capture extension: steps for consultants (Chrome, laptop)

The extension is for Y-Axis staff only. Clients do not install it and do not see it. Clients only open their own dashboard.

## Install (once)
1. Sign in to the dashboard as staff. Open the Extension tab and download the zip (or open /extension.zip while signed in as staff). Unzip it. You get a folder called y-axis-capture with manifest.json directly inside.
2. In Chrome open chrome://extensions. Switch on Developer mode (top right). Click Load unpacked and pick the y-axis-capture folder.
3. The setup page opens. The server address is filled in. Type your staff username and password and click Sign in. It says "Signed in as Consultant (...)".
4. Click the puzzle icon in Chrome and pin the red Y icon.

## Every day
1. Click the Y icon. Under "Working on client", choose the client you are applying for. It stays chosen until you change it. The page shows a small box at the bottom left: "Working on <client name>".
2. Apply on the job site as usual (LinkedIn Easy Apply, company portals, Keka, Workday and so on). Nothing else to press. When you submit and the site confirms, the extension saves a screenshot, the job title and company, and what was typed in the form (email, phone, name and the other answers) to that client's record.
3. When you move to the next person, choose the next client in the popup first.
4. If no client is chosen, the capture is held. It is matched to a client by the email, phone or name on the form (an equal email or phone attaches it; a name alone only makes a suggestion). Anything not matched waits on the dashboard under Needs review, where you click "Assign to this client".
5. If a capture did not happen, click the Y icon and press "Capture this page now" (or Alt+Shift+C).

Chrome shows a developer-mode warning until the extension is published on the Chrome Web Store. The extension never reads passwords or cookies.

## Missing role or company (v23)
The extension reads the job title and company from the job page and the page title. When one is still missing, staff open the client's job in the dashboard and use "Add the missing role / company", or "edit" in Needs review. Staff-typed values are marked "entered by <name>". On every server start, stored captures are re-read and any title or company found in their own saved text is filled in. Nothing is guessed.
