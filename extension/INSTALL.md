# Y-Axis capture extension: steps for consultants (Chrome, laptop)

The extension is for Y-Axis staff only. Clients do not install it and do not see it. Clients only open their own
dashboard.

## Install (once)

1. Sign in to the dashboard as staff and open the Extension tab. Press **Download** there, or open
   `/extension.zip` while signed in as staff. The file is `y-axis-capture-extension.zip`.
2. Unzip it. You get a folder called `y-axis-capture` with `manifest.json` directly inside.
3. In Chrome open `chrome://extensions`, switch on Developer mode (top right), choose **Load unpacked** and pick the
   `y-axis-capture` folder. Pin the red Y icon.
4. The setup page opens with the server address already filled in. Sign in with your staff username and password.
   It says "Signed in as Consultant (...)".
5. Click the icon and choose the client under **Working on client**. It stays chosen until you change it.

The Extension tab also has a **Sign the extension in** button: press it while signed in on the dashboard and the
extension takes that sign-in, so you do not have to type the password into the setup page.

## Which version do I have?

The popup header shows it (`v0.24.x`). The Extension tab shows the version the downloaded zip carries. If the two
differ, you are running an older copy: download the zip again, unzip over the old folder, and reload the extension
on `chrome://extensions`.

## Applying

Apply as usual. When the site confirms, the extension files the capture under the chosen client: the page, a
screenshot, the answers that went out, the resume file and its fingerprint, and a receipt number.

- If the site has no resume upload and builds the resume from its own answers, the capture says so and no file is
  recorded as sent.
- If the same application is filed again (a step, a reload, a retry after a slow server), it does not become a second
  application: it folds into the one already on the board, and the page tells you so.
- A submit that shows no confirmation after 20 seconds is filed as unconfirmed, so nothing is lost.
- Signed out? A notice appears on any page with an application form, and the capture is held until you sign in.

## When something looks wrong

Open the popup. It lists what was saved and what is waiting. "The server did not answer" means the hosted server is
probably waking (about half a minute); press Capture again, or let the held capture send itself.
