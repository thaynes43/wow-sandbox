# ADR-016: A PC that sends the game's files by itself

Date: 2026-12-24. Status: accepted. Builds on [ADR-002](002-site-stack-and-access.md), [ADR-008](008-export-uploads-and-records.md) and [ADR-015](015-gear.md). Tracker: OP1499.

## Context

The game writes `GearLedger.lua` and `Auc-ScanData.lua` at logout and at `/reload`, and somebody then had to upload them. People play on Windows. After one setup both files should arrive by themselves, without a window, without administrator rights and without anything to remember.

This is the only long-lived credential the site gives out, and the only code people run on their PC.

## Decisions

### 1. Every PC has a key of its own that can only send

- The key is random (256 bits), given out once and kept as SHA-256. It is good for its owner's gear file and auction scans, scans only for the market chosen at setup. It answers "ready", "stored", "refused" with the reason, and nothing about the site's data.
- Every request asks for the owner's access again, like the one-time links (ADR-002). Losing access removes the PCs with everything else the person holds. Coming back does not bring them back.
- A wrong, removed or foreign key gets the same answer to the byte, and so does one whose owner lost access.
- The table is `upload_pcs`, site-wide like the devices of ADR-012. At most five PCs a person. The daily limits are the person's, whichever way a file came. An upload records its way (`site`, `link`, `pc`) and the PC.
- Everyone with a PC is asked about once a day (`apps/web/pcs.ts`). It keeps their grant at Authentik from running out while they play and never visit.
- No MCP tool makes a key. Agents tell the user where the page is.

### 2. The command carries a code, not the key

The page's command holds a setup code (125 bits) that works once and for 15 minutes. The script trades it for the key. A key in the command would stay in the shell's history, on a clipboard and in a screenshot for as long as it works.

Code and key travel in the `Authorization` header, so they are in no address and no access log. Before it changes anything the script looks for the game, so a failed search does not use up the code. Then it says whose account the files go to.

### 3. The script is one file, served by the site

- [`apps/web/public/uploads/pc.ps1`](../../apps/web/public/uploads/pc.ps1), byte for byte the file in this repository, from the release that also has the endpoints it talks to. What was run is what is installed; nothing is fetched a second time.
- It is written for Windows PowerShell 5.1, which every Windows 10 and 11 has. The background part always runs in it. The commands also work in PowerShell 7.
- **It never updates itself.** It says its version with every upload. When the site has a newer one, the page shows it at the PC with a command to paste. That puts the new script in place and keeps the key. Until then the old one goes on, so the endpoints must keep working for it.

### 4. A task of the user that starts a waiting process

| Way | Why (not) |
| --- | --- |
| A task that starts the script every few minutes | Every start is a new process while they play, and a console window if anything goes wrong with hiding it |
| A shortcut in the Startup folder | A console window at every sign-in, and nothing starts it again when it stopped |
| **A task that starts it at sign-in, and it stays** | One start. It then sleeps, looks at the files' dates twice a minute and reads nothing until one changed. The task tries again every half hour, which does nothing while it runs |

- **No window.** `powershell.exe -WindowStyle Hidden` shows one before it hides it ([PowerShell#3028](https://github.com/PowerShell/PowerShell/issues/3028)). The task starts it with `conhost.exe --headless`, which never makes one. The switch is not documented by Microsoft, so the workflow watches the screen on two Windows versions, and setup reports a failure if the script does not come up.
- It runs with the user's normal rights, only while they are signed in, at Task Scheduler's low default priority. Registering it needs no administrator rights as long as the sign-in trigger names the user. Setup and update refuse to run as administrator, because the task could then only be removed as administrator.
- Task names are shared by everyone on a PC, so the user's name is in it.

### 5. When a file is sent

- **Complete:** two looks half a minute apart see the same date and size, the file begins with the addon's table and ends with its closing brace, and nothing changed while it was read. A file cut off by a crash waits for the next one.
- **In nobody's way:** it is opened for reading only and in a way that lets the game write, rename or delete it at the same moment. Windows still refuses to move another file over an open one. So the file is copied to memory in one go and closed, and only then looked at and compressed. How the game writes is not known.
- **Auction scans: a new time of a full scan.** The addon rewrites 58 MB at every logout. The time of each auction house's last full scan (`LastFullScan`) is what the site tells scans apart by (ADR-008, decision 4). Searching afterwards only takes listings out, so the first upload after a scan is the best one, and no later one is worth sending. A newer scan that broke off is not sent: it would only count as current prices, which come from Blizzard every hour.
- **Gear:** whenever the file changed, at most every three minutes, so that an evening of `/reload` stays within the 200 uploads a day.
- It asks the site whether it would take a file now, and sends it compressed, with a known length.
- No answer, a busy site, a redirect or anything that is not the site's own answer: again after 2, 4, 8, 16 and then every 30 minutes, an hour when the day's uploads are used up. A file the site fails on four times, or refuses, waits until it changes, a refused scan until there is a new one. A key that is refused ends it for good: it forgets the key, turns its task off and says why in the log.

### 6. What it keeps on the PC

Everything is in `%LOCALAPPDATA%\WowForeverUploads`: the script, its settings, what was sent last, and a log of at most 200 KB that numbers the game accounts instead of naming them. The key is encrypted with Windows' data protection (DPAPI) for that Windows user. `remove` takes away the task and these files by name, nothing else. It never writes to the game's folder.

## Who could abuse what

| | |
| --- | --- |
| A stolen key | Sends made-up gear and scans as that person until the PC is removed on the page, within their daily limits. Reads nothing. Scans can be taken back (ADR-008) |
| A stolen setup code | Useless once used or after 15 minutes. If the thief is first, the owner's setup fails and a PC they do not have is in their list |
| A command copied from someone else | Sends your files to their account. Setup names the account before anything is sent |
| A changed command | Can do anything on the PC, like any command. The page says what ours does and links to the source; it can be compared with the file in this repository |
| Another user of the PC | Cannot read the key (DPAPI, and the folder is the user's own). Can often write to the game's folder, and so send made-up gear in your name. An administrator of the PC can do everything |
| Another program of the same user | Can read the key, as it can read the browser's sign-ins |
| A malicious file in SavedVariables | Stays on the PC unless it begins and ends like the addon's. The site reads it with the strict reader, stores only known fields and keeps no file |
| A link or junction there | Not followed in place of a file or below an account's folder. `WTF` itself may be one, as people move it to another disk; what is behind it must still be the addon's file |
| A hostile network | Can only keep files from arriving. TLS 1.2 with Windows' certificate check, https only, no redirects, and only the site's own answer in its own words counts |

## Checked

The `pc-script` workflow runs on Windows Server 2022 and 2025, whose builds are close to Windows 10 22H2 and Windows 11 24H2, under both PowerShells, whenever the script changes. Nothing is replaced there except the site and the game:

- The pasted command, the real task, no new window on the screen while it starts, both files at the site, an unchanged scan not sent, update, removal on the site, a second setup, removal on the PC with nothing left. A file is at the site within about a minute of being written, 58 MB of scans too. Waiting takes at most 0.05 s of processor time a minute and about 100 MB of memory, most of it PowerShell itself.
- The key on the disk is not readable for another Windows user. Everything up to the start of the task works for a user without administrator rights.
- Microsoft Defender finds nothing in the script.

The site's own tests run the script with PowerShell 7 against the real endpoints.

## Not known

- **That Windows starts it at sign-in.** The workflow cannot sign in. It sees that the trigger is registered and starts the task itself.
- That a user without administrator rights gets it running, for the same reason. The same task runs there as the signed-in user with normal rights.
- How a security product other than Defender takes a script that runs hidden and sends files. `conhost.exe --headless` is on some companies' watch lists.
- How the game writes the file. The checks of decision 5 assume the least.
- What the installer of WoW Forever writes to the registry. The script tries what older versions wrote, then the usual folders, then asks.
