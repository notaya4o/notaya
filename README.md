# Notaya

A quiet notes app for phone and laptop. Notes, checklists, photos and files are kept in your own private GitHub repository. There is no server, no build step and nothing to pay for.

You need two repositories:

| Repository | Visibility | What it holds | Where it goes |
| --- | --- | --- | --- |
| `notes-app` | Public | The app (this folder) | A free GitHub organization used only for Notaya |
| `notes-data` | **Private** | Your notes and files | Your personal account |

## Why a separate organization

The app keeps your access token in the browser, tied to the website address. Every GitHub Pages site under one name, such as `yourname.github.io`, shares the same storage, so any other page published there could read the token. An organization that hosts only Notaya has an address of its own.

You can publish under your personal account instead if you have no other Pages sites there and won't add any.

## 1. Publish the app

1. Sign in to GitHub and open <https://github.com/account/organizations/new?plan=free>. You can also get there from your profile picture, **Organizations**, **New organization**, then the free plan.
2. Choose a name, for example `yourname-notes`. Choose that it belongs to your personal account, and finish. Skip inviting members.
3. Open <https://github.com/new>.
   - **Owner:** the new organization
   - **Repository name:** `notes-app`
   - **Visibility:** Public
   - Leave the other options as they are, then choose **Create repository**.
4. On the next page choose **uploading an existing file**.
5. Open this `notes-app` folder on your computer, select everything **inside** it, and drag it onto the page. `index.html` must end up at the top level, not inside another folder.
6. Wait for the upload to finish, then choose **Commit changes**.
7. Check that the `css`, `fonts`, `icons` and `js` folders are listed. The hidden file `.nojekyll` may be missing. If so, choose **Add file**, then **Create new file**, name it `.nojekyll`, and commit it empty.

If you use Git, this does the same as steps 4 to 7. Run it inside this folder, with your organization's name:

```bash
git init -b main && git add . && git commit -m "Notes" && git remote add origin https://github.com/yourname-notes/notes-app.git && git push -u origin main
```

## 2. Turn on GitHub Pages

1. In the `notes-app` repository, open **Settings**, then **Pages**.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
3. Set **Branch** to `main` and the folder to `/ (root)`, then choose **Save**.
4. After a few minutes the app is at `https://yourname-notes.github.io/notes-app/`.

## 3. Create the private repository for your notes

The app's own guide has these steps too, in Arabic and English.

1. Open <https://github.com/new?name=notes-data&visibility=private>.
2. **Owner** must be your personal account, not the organization.
3. Check that **Private** is selected. If the page offers a hash algorithm, keep **SHA-1**.
4. Choose **Create repository** and leave it empty.

## 4. Create the access token

1. Open <https://github.com/settings/personal-access-tokens/new?name=Notaya&expires_in=90&contents=write>. The name, the 90-day limit and the permission are filled in.
2. **Resource owner:** your personal account.
3. **Repository access:** choose **Only select repositories** and pick `notes-data`.
4. **Permissions:** check that **Contents** is **Read and write**. GitHub adds **Metadata: Read-only** itself. Nothing else is needed.
5. Choose **Generate token** and copy it. GitHub shows it only once.

Paste the token only into the app. Never put it in a chat, an email, a file or a repository. You can create a separate token for each device, so that losing one device means deleting only that token.

## 5. Install on a phone

**iPhone and iPad.** Install first and connect afterwards, because the installed app doesn't share data with Safari.

1. Open the app's address in Safari.
2. Tap **Share**, then **Add to Home Screen**, then **Add**.
3. Open Notaya from the Home Screen and connect there.

**Android.** Open the address in Chrome, open the menu, and tap **Add to Home screen** or **Install app**.

**Laptop.** Use it in the browser, or in Chrome or Edge choose the install icon in the address bar.

## 6. Connect

Enter your GitHub username, `notes-data`, `main` and the token. The app tests the connection before saving anything, and refuses a public repository.

## When the token expires

After 90 days the app shows an error and stops syncing. Your changes stay on the device. Create a new token as in step 4, then open **Settings**, **Replace token** in the app and paste it. Don't use **Disconnect** for this: it erases unsynced changes.

**If you lose a device,** delete its token at <https://github.com/settings/personal-access-tokens>. That stops it from reaching GitHub. Notes already stored on the device stay there.

## Good to know

- **Anyone who can change `notes-app` could change it to read your token.** Keep the organization to yourself and turn on two-factor authentication. Don't connect to a copy of Notaya run by someone you don't trust.
- **Notes are not encrypted by the app.** They are readable to anyone who can unlock your device's browser, and to GitHub.
- **Deleted is not gone from history.** "Delete forever" removes a note from the app and the repository's current files. Older versions stay in the Git history.
- **Files can be up to 25 MB each.** Large photos are made smaller unless you choose **Keep original size**.
- **Edits on two devices at once** are both kept. One gets the label "Conflict copy".
- **Browsers can clear a website's storage.** Anything already synced loads again after you reconnect.

## Editing notes with Claude or by hand

Each note is one Markdown file. The app writes a `README.md` into an empty `notes-data` repository that explains the format.

## Changing the app

It is plain HTML, CSS and JavaScript. After changing any file:

1. Change `VERSION` at the top of `sw.js`. Without this, people keep the old version.
2. If you added or removed a file, update the `FILES` list there.
3. Run the tests and upload the changed files. The app then offers **Reload** to people who have it open.

Run the tests with Python 3 and Chrome or Chromium:

```bash
python3 tests/run.py
```

To try the app with sample notes and a simulated GitHub, start a local server in this folder:

```bash
python3 -m http.server 4173 --bind 127.0.0.1
```

Then open <http://127.0.0.1:4173/tests/demo.html>. Add `?lang=ar`, or a state such as `?state=offline`, `auth`, `rate`, `file`, `slow`, `empty` or `setup`.

## Licenses

- IBM Plex Sans Arabic: SIL Open Font License 1.1, in `fonts/LICENSE-IBM-Plex.txt`
- Lucide icons: ISC License, in `js/LICENSE-lucide.txt`
