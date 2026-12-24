// What the script for PCs does, step by step (ADR-016). Time stands still
// between looks: each `Look` is one round of the background part.

import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { CODE, findPowerShell, gearFile, makePc, powershell, scanFile, SCRIPT, startStandIn } from "./made-up-pc.js";

const skip = findPowerShell() ? false : "PowerShell is not installed here";
const GEAR = "GearLedger.lua";
const SCANS = "Auc-ScanData.lua";
const pcs = [];
const sites = [];
let pc;
let site;

beforeEach(async () => {
  if (skip) return;
  pcs.push((pc = makePc()));
  sites.push((site = await startStandIn()));
});
after(async () => {
  for (const one of sites) await one.close();
  for (const one of pcs) one.remove();
});

/** Waits are over: the next look may try again. */
const LATER = "foreach ($s in @($m.Values)) { if ($s -is [hashtable]) { $s.after = [DateTime]::MinValue } }\n";
const bodies = () => site.sent().map((r) => r.body);

test("the script is plain ASCII and names the version the site expects", { skip }, () => {
  const text = readFileSync(SCRIPT, "latin1");
  assert.match(text, /^[\t\r\n\x20-\x7e]+$/);
  const version = /^\$Version = (\d+)$/m.exec(text)[1];
  const expected = /PC_SCRIPT_VERSION = (\d+);/.exec(readFileSync(new URL("../../packages/uploads/src/pcs.ts", import.meta.url), "utf8"))[1];
  assert.equal(version, expected);
});

test("fetched and run the way the page says, it is the whole script", { skip }, async () => {
  const { text } = await powershell(["-Command", `$env:LOCALAPPDATA='${pc.local}'; . ([scriptblock]::Create((irm ${site.url}/uploads/pc.ps1))); $Self.ToString().Length; & ([scriptblock]::Create((irm ${site.url}/uploads/pc.ps1))) status`]);
  assert.match(text, new RegExp(`^${readFileSync(SCRIPT).length}\\s+This PC is not set up\\. Get the command for it at https://wowforever`));
});

test("setup trades the code for a key and installs exactly the script it was run from", { skip }, async () => {
  const out = await pc.setUp(site, "'tasks: ' + ($Task -join ' ')");
  assert.match(out, /Game folder: .*World of Warcraft\n/);
  assert.match(out, /set up as "Made-up PC"\. Its files go to the account of Test Member, auction scans to US Normal Alliance\./);
  assert.match(out, /tasks: unregistered registered/);
  assert.ok(!out.includes(site.key));
  assert.deepEqual(site.requests.map((r) => [r.method, r.path, r.secret, r.version, r.body]), [["POST", "/uploads/pc", CODE, "1", ""]]);
  assert.deepEqual(pc.files(), ["running.json", "settings.json", "uploads.ps1"]);
  assert.equal(readFileSync(join(pc.base, "uploads.ps1"), "utf8"), readFileSync(SCRIPT, "utf8"));
  assert.deepEqual({ ...pc.settings(), key: "" }, { site: site.url, game: pc.game, name: "Made-up PC", key: "", stopped: "" });
  assert.ok(!JSON.stringify(pc.settings()).includes(site.key));
});

test("setup changes nothing when it cannot be done", { skip }, async () => {
  assert.match(await pc.run("try { Invoke-Setup } catch { $_.Exception.Message }", { site: site.url, command: "setup WRONG-00000-00000-00000-00000" }), /Not set up: This setup command is wrong, was used or ran out\./);
  // The code is still good after these, because the site was never asked.
  const attempt = (more) => pc.run(`${more}\ntry { Invoke-Setup } catch { $_.Exception.Message }`, { site: site.url, command: `setup ${CODE}` });
  assert.match(await attempt("function Test-Elevated { $true }"), /running as administrator/);
  assert.match(await attempt("function Test-Windows { $false }"), /Windows only/);
  assert.match(await attempt(`$GameFolder = '${pc.local}'`), /There is no _forever_ in ".*Local App Data"\. Nothing was changed\./);
  assert.match(await attempt("$Site = 'http://example.test'"), /must be an https address/);
  assert.equal(site.requests.length, 1);
  assert.match(await attempt("function Register-Watcher { throw 'The task was refused.' }"), /Not set up: The task was refused\. Nothing of it is left on this PC\. Remove "Made-up PC" at .* and get a new command there\./);
  assert.ok(!existsSync(pc.base));
});

test("when Windows does not let go of a task, the key goes all the same", { skip }, async () => {
  await pc.setUp(site);
  const stuck = "function Unregister-Watcher { throw 'Windows did not remove the task.' }\n";
  assert.match(await pc.run(`${stuck}try { Invoke-Remove } catch { $_.Exception.Message }`), /^Windows did not remove the task\.$/);
  assert.ok(!existsSync(pc.base));
  // The same in the middle of a setup, whose code is used up by then.
  site.code = CODE;
  const out = await pc.run(`${stuck}try { Invoke-Setup } catch { $_.Exception.Message }`, { site: site.url, command: `setup ${CODE}` });
  assert.match(out, /Not set up: Windows did not remove the task\. Windows did not remove the task\. Remove "Made-up PC" at/);
  assert.ok(!existsSync(pc.base));
});

test("a process that is not its own is left alone, whatever Windows says about it", { skip }, async () => {
  await pc.setUp(site);
  // The number of a process that ended, given to one whose start is not ours to see, to one that started later, to none.
  const hidden = "function Get-Process { $p = New-Object psobject; $p | Add-Member ScriptProperty StartTime { throw 'Access is denied' }; $p }\n";
  assert.match(await pc.run(`"[$(Get-Watcher)]"; ${hidden}"[$(Get-Watcher)]"; Save 'running.json' @{ id = 999999; started = '1' }; Invoke-Remove`), /^\[\]\n\[\]\nRemoved:/);
});

test("the game folder is found from any folder in it, or asked for", { skip }, async () => {
  const inside = join(pc.game, "_forever_", "WTF");
  const out = await pc.run(
    [`Get-GameRoot '${pc.game}'`, `Get-GameRoot '${inside}'`, `"[$(Get-GameRoot '${pc.local}')]"`, `function Get-InstalledGames { $null; '' }`, `function Read-Host { ' "${inside}" ' }`, "Resolve-Game"].join("\n"),
  );
  assert.deepEqual(out.split("\n"), [pc.game, pc.game, "[]", "The game was not found in the usual places.", pc.game]);
  // An old entry for a disk that is gone does not end the search, and "." is where the person is.
  const more = await pc.run(`function Get-InstalledGames { 'Q:\\Games\\World of Warcraft'; '|'; '${pc.game}' }; Resolve-Game; Set-Location '${inside}'; $GameFolder = '.'; Resolve-Game`);
  assert.deepEqual(more.split("\n"), [pc.game, pc.game]);
});

test("a file is sent once it has stopped changing, and not again until it changes", { skip }, async () => {
  pc.write(GEAR, gearFile(1));
  await pc.setUp(site, `Look; "after one look: $((Read-Sent).Count)"; Look; Look; Look`);
  assert.deepEqual(bodies(), [gearFile(1)]);
  assert.deepEqual(site.requests.slice(1).map((r) => [r.method, r.path, r.secret]), [["GET", "/gear/upload/pc", site.key], ["PUT", "/gear/upload/pc", site.key]]);

  // A new process remembers what was dealt with.
  await pc.run("Look; Look");
  assert.equal(bodies().length, 1);
  pc.write(GEAR, gearFile(2));
  await pc.run("Look; 'one'");
  assert.equal(bodies().length, 1);
  await pc.run("Look; Look; Look");
  assert.deepEqual(bodies(), [gearFile(1), gearFile(2)]);
});

test("many /reload in a row are one upload", { skip }, async () => {
  pc.write(GEAR, gearFile(1));
  const next = join(pc.root, "next.lua");
  writeFileSync(next, gearFile(2));
  await pc.setUp(site, `Look; Look; Copy-Item '${next}' '${pc.path(GEAR)}'; Look; Look; Look; "sent: $((Read-Sent).Count)"\n${LATER}Look`);
  assert.deepEqual(bodies(), [gearFile(1), gearFile(2)]);
});

test("a half-written file is not sent", { skip }, async () => {
  const whole = gearFile(1);
  // Cut in the middle, after an inner table, right before the last brace, and empty.
  for (const [i, end] of [whole.length >> 1, whole.indexOf("\t},\r\n") + 2, whole.lastIndexOf("}"), 0].entries()) pc.write(GEAR, whole.slice(0, end), `CUT#${i}`);
  await pc.setUp(site, "Look; Look; Look");
  assert.deepEqual(bodies(), []);
  assert.equal(pc.log().match(/not complete\. Waiting until the game writes it again\./g).length, 4);
  pc.write(GEAR, whole, "CUT#1");
  await pc.run("Look; Look");
  assert.deepEqual(bodies(), [whole]);
});

test("a file the game writes to in the meantime is not sent as it was", { skip }, async () => {
  pc.write(GEAR, gearFile(1));
  const next = join(pc.root, "next.lua");
  writeFileSync(next, gearFile(2));
  // The game writes again while the first state is being read.
  await pc.setUp(site, `$real = \${function:Read-GameFile}; function Read-GameFile($path) { $copy = & $real $path; Copy-Item '${next}' $path; , $copy }\nLook; Look`);
  assert.deepEqual(bodies(), []);
  await pc.run("Look; Look");
  assert.deepEqual(bodies(), [gearFile(2)]);
});

test("reading never gets in the game's way, and a file that is locked waits", { skip }, async () => {
  pc.write(GEAR, gearFile(1));
  const path = pc.path(GEAR);
  const out = await pc.setUp(
    site,
    `$open = Open-GameFile '${path}'; Copy-Item '${path}' '${path}.new'
[IO.File]::AppendAllText('${path}', 'more'); Move-Item '${path}' '${path}.bak'; Remove-Item '${path}.bak'; $open.Dispose()
Move-Item '${path}.new' '${path}'; $lock = [IO.File]::Open('${path}', 'Open', 'ReadWrite', 'None')
Look; Look; $lock.Dispose(); Look; 'waiting'
${LATER}Look`,
  );
  assert.match(out, /gear, account 1: could not be read or sent \(IOException\)\.\nwaiting\ngear, account 1: sent\./);
  assert.deepEqual(bodies(), [gearFile(1)]);
});

test("another file in its place stays on the PC", { skip }, async () => {
  pc.write(GEAR, "my diary\r\n}\r\n");
  pc.write(SCANS, gearFile(1));
  await pc.setUp(site, "Look; Look; Invoke-Send");
  assert.equal(site.requests.length, 1);
});

// On Windows a link to a file needs an administrator, as the workflow's user is.
test("links are not followed below the account folder, but the game may be elsewhere", { skip }, async () => {
  pc.write(GEAR, gearFile(1), "PLAIN#1");
  pc.write(GEAR, gearFile(2), "elsewhere");
  pc.write(GEAR, gearFile(3), "FILE#1");
  const outside = join(pc.root, "outside");
  renameSync(join(pc.accounts, "elsewhere"), outside);
  symlinkSync(outside, join(pc.accounts, "FOLDER#1"), "junction");
  renameSync(pc.path(GEAR, "FILE#1"), join(pc.root, "other.lua"));
  symlinkSync(join(pc.root, "other.lua"), pc.path(GEAR, "FILE#1"));
  // The whole WTF folder may be a link: people move it to another disk.
  renameSync(join(pc.game, "_forever_", "WTF"), join(pc.root, "WTF"));
  symlinkSync(join(pc.root, "WTF"), join(pc.game, "_forever_", "WTF"), "junction");
  await pc.setUp(site, "Look; Look; Look");
  assert.deepEqual(bodies(), [gearFile(1)]);
  assert.equal(pc.log().match(/there is a link in its place\. Left alone\./g).length, 2);
});

test("an auction file is sent for a new full scan only", { skip }, async () => {
  const looks = () => pc.run("Look; Look; Look");
  const count = () => bodies().length;
  pc.write(SCANS, scanFile([null]));
  await pc.setUp(site, "Look; Look");
  assert.equal(count(), 0, "no scan yet");
  pc.write(SCANS, scanFile([1000, 900], { searchedAt: 1000 }));
  await looks();
  assert.equal(count(), 1, "the first full scan");
  pc.write(SCANS, scanFile([1000, 900], { searchedAt: 5000, rope: "return {fewer}" }));
  await looks();
  assert.equal(count(), 1, "the same scan after some searching");
  pc.write(SCANS, scanFile([1000, 900], { searchedAt: 6000, brokenOff: true }));
  await looks();
  assert.equal(count(), 1, "a newer scan that broke off");
  pc.write(SCANS, scanFile([1000], { searchedAt: 7000 }));
  await looks();
  assert.equal(count(), 1, "one auction house was dropped");
  pc.write(SCANS, scanFile([1000, 8000], { searchedAt: 8000 }));
  await looks();
  assert.equal(count(), 2, "a new full scan of the other house");
  assert.deepEqual(site.sent().map((r) => r.path), ["/auctions/upload/pc", "/auctions/upload/pc"]);
  assert.match(pc.log(), /auctions, account 1: no new full scan in it\. Not sent\./);
});

test("the scan's time is found wherever it is in a large file", { skip }, async () => {
  // The file is read in pieces of 1,000,000 characters: put the time across the border, at every offset that matters.
  const before = scanFile([1766400000], { rope: "" }).indexOf('["LastFullScan"]');
  for (const [i, offset] of [0, 5, 16, 18, 24, 29, 30].entries()) pc.write(SCANS, scanFile([1766400000], { rope: "x".repeat(1_000_000 - before - offset) }), `BIG#${i}`);
  const out = await pc.run(`foreach ($f in Get-GameFiles '${pc.game}') { if (Test-Path $f.path) { $s = Open-GameFile $f.path; "$(Read-ScanTimes $s)"; $s.Dispose() } }`);
  assert.deepEqual(out.split("\n"), Array(7).fill("1766400000"));
});

test("every game account is looked at, and the log names none of them", { skip }, async () => {
  pc.write(GEAR, gearFile(1), "FIRSTPERSON");
  pc.write(GEAR, gearFile(2), "12345678#2");
  pc.write(SCANS, scanFile([1000]), "12345678#2");
  await pc.setUp(site, "Look; Look");
  assert.deepEqual(site.sent().map((r) => r.path).sort(), ["/auctions/upload/pc", "/gear/upload/pc", "/gear/upload/pc"]);
  const log = pc.log();
  assert.match(log, /gear, account 1: sent\. The site says: stored\.\r\n/);
  assert.match(log, /gear, account 2: sent\./);
  assert.ok(!/FIRSTPERSON|12345678|Secretname|wowpc_|Player-/.test(log), log);
  assert.ok(!log.includes(pc.root));
});

test("a refused file is not sent again until it changes", { skip }, async () => {
  await pc.setUp(site);
  pc.write(GEAR, gearFile(1));
  pc.write(SCANS, scanFile([1000]));
  const ready = [200, { status: "ready" }];
  site.plan = [ready, [413, "<html>too large</html>"], ready, [422, { status: "refused", reason: "wrong_market", message: "The file is from Horde, not US Normal Alliance." }]];
  await pc.run(`Look; Look\n${LATER}Look; Look`);
  assert.equal(site.sent().length, 2);
  assert.match(pc.log(), /gear, account 1: sent\. The site says: too large\./);
  assert.match(pc.log(), /auctions, account 1: sent\. The site says: refused\. The file is from Horde/);
  // Searching the auction house later does not make a refused scan worth another try.
  pc.write(SCANS, scanFile([1000], { searchedAt: 2000 }));
  await pc.run("Look; Look");
  assert.equal(site.sent().length, 2);
});

test("when the site or the network is away it tries again later, less and less often", { skip }, async () => {
  pc.write(GEAR, gearFile(1));
  const gate = '$waits = New-Object Collections.ArrayList; function Wait { [void]$waits.Add([Math]::Round(($m["gear MADEUP#1"].after - [DateTime]::UtcNow).TotalMinutes)) }\n';
  await pc.setUp(site);
  site.plan = [
    [503, { error: "unavailable", message: "Access can't be checked right now. Try again later." }],
    [502, "error code: 502"],
    // Somewhere else: a redirect is an answer like any other, never followed.
    [302, "", { location: `${site.url}/elsewhere` }],
    [200, { status: "ready" }],
    [500, { status: "failed", reason: "error", message: "Something went wrong on the site." }],
    [200, "<html>Sign in to the hotel's network</html>"],
    [200, { status: "ready" }],
    [200, "<html>Sign in to the hotel's network</html>"],
    [429, { error: "too_many", message: "That is 200 uploads in 24 hours. Try again later." }],
  ];
  const out = await pc.run(`${gate}Look; Look; Wait; Look; Look\n${`${LATER}Look; Wait\n`.repeat(7)}"waits: $waits"`);
  assert.match(out, /waits: 2 4 8 16 30 30 60 3$/);
  assert.ok(!site.requests.some((r) => r.path === "/elsewhere"));
  assert.equal(pc.log().match(/It tries again later/g).length, 7);
  assert.equal(pc.log().match(/the answer was not from the site \((502|302|200)\)/g).length, 4);
  // Sent three times: the site failed, the hotel's network answered, and then it was stored.
  assert.equal(site.sent().length, 3);
  assert.equal(bodies().at(-1), gearFile(1));

  // Nobody listening at all.
  await site.close();
  pc.write(GEAR, gearFile(2));
  await pc.run("Look; Look; Look");
  assert.match(pc.log(), /not sent, the site could not be reached \(0\)\. It tries again later\.\r\n$/);
});

test("a file the site cannot finish is left alone after a few times, until it changes", { skip }, async () => {
  await pc.setUp(site);
  pc.write(GEAR, gearFile(1));
  const ready = [200, { status: "ready" }];
  const failed = [500, { status: "failed", reason: "error", message: "Something went wrong on the site." }];
  site.plan = Array(4).fill([ready, failed]).flat();
  await pc.run(`Look; Look\n${`${LATER}Look\n`.repeat(6)}`);
  assert.equal(site.sent().length, 4);
  assert.match(pc.log(), /\(500\)\. It waits until the game writes the file again\.\r\n$/);
  pc.write(GEAR, gearFile(2));
  await pc.run("Look; Look");
  assert.equal(bodies().at(-1), gearFile(2));
});

test("when the key was removed it stops for good, says why and forgets the key", { skip }, async () => {
  pc.write(GEAR, gearFile(1));
  await pc.setUp(site);
  site.key = "wowpc_another";
  // The background part ends by itself, without its pauses here.
  assert.match(await pc.run('$LookSeconds = 0; Start-Watch; "tasks: $Task"'), /tasks: disabled$/);
  const requests = site.requests.length;
  assert.equal(pc.settings().key, "");
  assert.match(pc.log(), /The site no longer takes files from this PC: it was removed there, or its owner lost access\. To go on, add it again at http/);
  pc.write(GEAR, gearFile(2));
  const out = await pc.run("Look; Look; Invoke-Status; try { Invoke-Send } catch { $_.Exception.Message }; try { Invoke-Update } catch { $_.Exception.Message }");
  assert.equal(site.requests.length, requests, "it never asks again");
  assert.equal(out.match(/The site no longer takes files from this PC/g).length, 3);
});

test("a key that Windows cannot read any more is not the end, and is named", { skip }, async () => {
  pc.write(GEAR, gearFile(1));
  await pc.setUp(site);
  const requests = site.requests.length;
  const out = await pc.run("$back = ${function:Unprotect-Key}; function Unprotect-Key { throw 'bad data' }; Look; Look; Look; Invoke-Status\n" + `Set-Item function:Unprotect-Key $back; ${LATER}Look`);
  assert.equal(out.match(/Windows cannot read this PC's key\./g).length, 2);
  assert.match(out, /gear, account 1: sent\. The site says: stored\.$/);
  assert.equal(site.requests.length, requests + 2);
});

test("the background part ends when it is removed, and lives through trouble with its own files", { skip }, async () => {
  pc.write(GEAR, gearFile(1));
  // The first look fails outright, as when "send" writes the same file. After the fourth it is removed.
  const code = `$LookSeconds = 0; $n = @{ looks = 0 }; $real = \${function:Invoke-Look}
function Invoke-Look { if ($n.looks -eq 0) { throw 'busy' }; & $real @args }
function Start-Sleep { $n.looks++; if ($n.looks -eq 4) { Remove-Files } }
Start-Watch; "ended after $($n.looks) looks"`;
  assert.match(await pc.setUp(site, code), /ended after 4 looks$/);
  assert.equal(bodies().length, 1);
  assert.ok(!existsSync(pc.base));
});

test("send sends both files at once, changed or not", { skip }, async () => {
  await pc.setUp(site);
  assert.match(await pc.run("try { Invoke-Send } catch { $_.Exception.Message }"), /nothing to send yet/);
  pc.write(GEAR, gearFile(1));
  pc.write(SCANS, scanFile([1000]));
  for (const times of [1, 2]) {
    assert.match(await pc.run("Invoke-Send"), /gear, account 1: sent\. The site says: stored\.\nauctions, account 1: sent\. The site says: stored\./);
    assert.equal(bodies().length, times * 2);
  }
});

test("status says how it goes", { skip }, async () => {
  pc.write(GEAR, gearFile(1));
  await pc.setUp(site, "Look; Look");
  const out = await pc.run("Invoke-Status");
  assert.match(out, /WoW Forever uploads, version 1\n {2}This PC: +Made-up PC\n/);
  assert.match(await pc.run("function Test-TaskReady { $false }; Invoke-Status"), /Running: +no, and its task is missing\. Set this PC up again at/);
  assert.match(out, /Running: +no, it starts again within half an hour\n {2}Site says: +ready to take files from this PC\n/);
  assert.match(out, /gear, account 1: last sent \d{4}-\d\d-\d\d \d\d:\d\d, stored\n {2}auctions, account 1: the game has not written this file\n/);
  assert.ok(!out.includes(site.key));
});

test("update puts the new version in place and keeps the key", { skip }, async () => {
  await pc.setUp(site);
  const before = pc.settings();
  writeFileSync(join(pc.base, "uploads.ps1"), "an older version");
  assert.match(await pc.run(`Invoke-Update; "tasks: $Task"`), /Version 1 is installed and running\.\ntasks: stopped registered$/);
  assert.equal(readFileSync(join(pc.base, "uploads.ps1"), "utf8"), readFileSync(SCRIPT, "utf8"));
  assert.deepEqual(pc.settings(), before);
  assert.deepEqual(site.requests.slice(1).map((r) => [r.method, r.path, r.version]), [["GET", "/gear/upload/pc", "1"]], "the site learns the version at once");
  assert.match(await pc.run("function Test-Elevated { $true }; try { Invoke-Update } catch { $_.Exception.Message }"), /running as administrator/);
  assert.match(await pc.run("function Register-Watcher { throw 'Access is denied.' }; try { Invoke-Update } catch { $_.Exception.Message }"), /^Not updated: Access is denied\. Files may not be sent until you run the update again\.$/);
  assert.deepEqual(pc.settings(), before);
});

test("remove takes away its own files and nothing else", { skip }, async () => {
  pc.write(GEAR, gearFile(1));
  await pc.setUp(site, "Look; Look");
  assert.ok(pc.files().includes("log.txt") && pc.files().includes("sent.json"));
  writeFileSync(join(pc.base, "mine.txt"), "not the script's");
  assert.match(await pc.run(`Invoke-Remove; "tasks: $Task"`), /Removed: .*\/uploads until you remove it there\.\ntasks: unregistered$/);
  assert.deepEqual(pc.files(), ["mine.txt"]);
  assert.equal(readFileSync(pc.path(GEAR), "utf8"), gearFile(1));
  // Without anything set up it still cleans up, and says the same.
  assert.match(await pc.run("Invoke-Remove"), /Removed:/);
});

test("the log stays small", { skip }, async () => {
  await pc.setUp(site, "$Said.aloud = $false; foreach ($i in 1..40) { Write-Log ('x' * 9000) }; (Get-ChildItem $Base -Filter 'log*').Length -join ' '");
  assert.deepEqual(pc.files().filter((f) => f.startsWith("log")), ["log.old.txt", "log.txt"]);
  for (const name of ["log.old.txt", "log.txt"]) assert.ok(readFileSync(join(pc.base, name)).length < 120_000);
});
