// The script for PCs with nothing replaced: Windows' own task, data protection
// and registry, against a stand-in for the site. It changes the Windows it runs
// on, so it runs only where the workflow says so (PC_REAL_TASK).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { installedCommand, setupCommand, updateCommand } from "../../packages/uploads/src/setup-command.ts";
import { CODE, gearFile, makePc, powershell, scanFile, SCRIPT, startStandIn } from "./made-up-pc.js";

const skip = process.platform === "win32" && process.env.PC_REAL_TASK === "1" ? false : "only on the Windows of the workflow";
const GEAR = "GearLedger.lua";
const SCANS = "Auc-ScanData.lua";
const UAC = ["HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System", "/v", "EnableLUA", "/t", "REG_DWORD"];
const reg = (...args) => execFileSync("reg.exe", args, { stdio: "ignore" });
const paste = (command) => powershell(["-Command", command]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, true_, seconds) {
  const began = Date.now();
  while (!(await true_())) {
    assert.ok(Date.now() - began < seconds * 1000, `${what}: not within ${seconds} seconds`);
    await sleep(1000);
  }
  return Math.round((Date.now() - began) / 1000);
}

/** The processes that run the installed script, and the task, as Windows sees them. */
async function look() {
  const { text } = await powershell([
    "-Command",
    `$t = Get-ScheduledTask -TaskName "WoW Forever uploads ($([Environment]::UserName))" -ErrorAction SilentlyContinue
$p = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*uploads.ps1* watch*' -and $_.ProcessId -ne $PID } | ForEach-Object { @{ id = $_.ProcessId; name = $_.Name; privateMb = [Math]::Round($_.PrivatePageCount / 1MB); cpuSeconds = ($_.KernelModeTime + $_.UserModeTime) / 1e7; priority = $_.Priority } })
@{ processes = $p; task = if ($t) { @{ state = "$($t.State)"; user = $t.Principal.UserId; logon = "$($t.Principal.LogonType)"; level = "$($t.Principal.RunLevel)"; triggers = @($t.Triggers | ForEach-Object { $_.CimClass.CimClassName }); next = "$((($t | Get-ScheduledTaskInfo).NextRunTime - (Get-Date)).TotalMinutes)" } } else { $null } } | ConvertTo-Json -Depth 4 -Compress`,
  ]);
  return JSON.parse(text);
}

/** Everything that becomes visible on the screen while `work` runs. */
async function windowsDuring(seconds, work) {
  const watcher = powershell(["-File", fileURLToPath(new URL("windows.ps1", import.meta.url)), String(seconds)]);
  await sleep(5000);
  await work();
  const lines = (await watcher).text.trim().split(/\r?\n/);
  assert.deepEqual([lines[0], lines.at(-1)], ["watching", "done"]);
  return lines.slice(1, -1);
}

const cleanUp = [];
after(async () => {
  for (const step of cleanUp.reverse()) await step();
});

test("from the pasted command to its removal", { skip, timeout: 900_000 }, async (t) => {
  const base = join(process.env.LOCALAPPDATA, "WowForeverUploads");
  const pc = makePc();
  const site = await startStandIn();
  cleanUp.push(() => pc.remove(), () => site.close(), () => paste("Get-ScheduledTask 'WoW Forever uploads*' | Unregister-ScheduledTask -Confirm:$false"));
  const say = (text) => t.diagnostic(text);
  const log = () => readFileSync(join(base, "log.txt"), "utf8");
  const put = (path) => site.sent().filter((r) => r.path === path);
  pc.write(GEAR, gearFile(1));
  reg("add", "HKLM\\SOFTWARE\\WOW6432Node\\Blizzard Entertainment\\World of Warcraft", "/v", "InstallPath", "/d", join(pc.game, "_retail_") + "\\\\", "/f");

  // The runner's user is an administrator. That is refused, and the code stays good.
  assert.match((await paste(setupCommand(site.url, CODE))).text, /running as administrator/);
  assert.ok(!existsSync(base));
  reg("add", ...UAC, "/d", "0", "/f");
  cleanUp.push(() => reg("add", ...UAC, "/d", "1", "/f"));

  // A console program started the usual way does show a window, so an empty list below means something.
  const usual = await windowsDuring(12, () => paste("Start-Process cmd.exe -ArgumentList '/c ping -n 3 127.0.0.1'"));
  assert.notDeepEqual(usual, []);
  let out;
  const shown = await windowsDuring(30, async () => {
    out = (await paste(setupCommand(site.url, CODE))).text;
  });
  say(out);
  assert.match(out, /Game folder: .*World of Warcraft/);
  assert.match(out, /set up as "Made-up PC"/);
  assert.deepEqual(shown, [], "no window appears");

  // Putting another file in the place of an open one works only some of the ways,
  // so what counts is how short a large file is open.
  const replaced = await paste(`. '${SCRIPT}'; $p = '${join(pc.root, "a.txt")}'; Set-Content $p old; Set-Content "$p.new" new; $open = Open-GameFile $p; cmd.exe /c move /Y "$p.new" "$p"; [IO.File]::WriteAllText("$p.new", 'newer'); try { [IO.File]::Replace("$p.new", $p, "$p.bak"); 'replace: works' } catch { "replace: $($_.Exception.GetBaseException().Message)" }; $open.Dispose(); Get-Content $p`);
  say(`replaced while open: ${replaced.text}`);
  const open = await paste(`. '${SCRIPT}'; $p = '${join(pc.root, "large.txt")}'; [IO.File]::WriteAllBytes($p, (New-Object byte[] 58000000)); (Measure-Command { [void](Read-GameFile $p) }).TotalMilliseconds`);
  say(`58 MB are open for ${open.text.trim()} ms`);
  assert.ok(Number(open.text) < 1500);

  const { task, processes } = await look();
  say(JSON.stringify({ task, processes }));
  assert.equal(task.level, "Limited");
  assert.equal(task.logon, "Interactive");
  assert.deepEqual(task.triggers.sort(), ["MSFT_TaskLogonTrigger", "MSFT_TaskTimeTrigger"]);
  assert.ok(Number(task.next) > 0 && Number(task.next) <= 31, "Windows starts it again within half an hour");
  assert.deepEqual(processes.map((p) => p.name).sort(), ["conhost.exe", "powershell.exe"]);

  // The key is on the disk only as this Windows user can read it.
  const settings = readFileSync(join(base, "settings.json"), "utf8");
  assert.ok(!settings.includes(site.key) && !settings.includes(Buffer.from(site.key).toString("base64")) && !settings.includes(Buffer.from(site.key, "utf16le").toString("base64")));
  assert.ok((await paste(`. '${SCRIPT}'; Unprotect-Key (Read-Saved 'settings.json').key`)).text.includes(site.key));

  say(`gear on the site after ${await until("the first gear file", () => put("/gear/upload/pc").length === 1, 100)} s`);
  assert.equal(put("/gear/upload/pc")[0].body, gearFile(1));
  pc.write(SCANS, scanFile([1000], { rope: "x".repeat(58_000_000) }));
  say(`58 MB of scans on the site after ${await until("the scan", () => put("/auctions/upload/pc").length === 1, 100)} s`);
  pc.write(SCANS, scanFile([1000], { searchedAt: 2000, rope: "x".repeat(58_000_000) }));
  await until("the look at the same scan", () => /no new full scan in it/.test(log()), 100);
  assert.equal(put("/auctions/upload/pc").length, 1);
  // What it costs while there is nothing to do.
  const cpu = async () => (await look()).processes.find((p) => p.name === "powershell.exe");
  const idle = await cpu();
  await sleep(60_000);
  const later = await cpu();
  say(`waiting: ${(later.cpuSeconds - idle.cpuSeconds).toFixed(3)} s of processor time in a minute, ${later.privateMb} MB of memory`);

  const status = (await paste(installedCommand("status"))).text;
  say(status);
  assert.match(status, /Running: +yes\r?\n +Site says: +ready to take files from this PC/);
  assert.match((await paste(installedCommand("send"))).text, /gear, account 1: sent\. The site says: stored\.\r?\nauctions, account 1: sent\./);

  assert.match((await paste(updateCommand(site.url))).text, /Version \d+ is installed and running\./);
  const updated = (await look()).processes;
  assert.equal(updated.length, 2, "the old one is gone");
  assert.ok(!updated.some((p) => processes.some((q) => q.id === p.id)));

  // Removed on the site: it stops for good.
  const key = site.key;
  site.key = "wowpc_another";
  pc.write(SCANS, scanFile([1000, 3000]));
  await until("the end of the background part", async () => (await look()).processes.length === 0, 120);
  assert.equal((await look()).task.state, "Disabled");
  assert.match(log(), /The site no longer takes files from this PC/);
  assert.equal(JSON.parse(readFileSync(join(base, "settings.json"), "utf8")).key, "");

  // Set up again, then removed on the PC.
  Object.assign(site, { key, code: CODE });
  assert.match((await paste(setupCommand(site.url, CODE))).text, /set up as "Made-up PC"/);
  const before = readdirSync(pc.accounts, { recursive: true });
  const removed = (await paste(installedCommand("remove"))).text;
  say(removed);
  assert.match(removed, /Removed: the task, the key and the script's files\./);
  assert.deepEqual(await look(), { processes: [], task: null });
  assert.ok(!existsSync(base));
  assert.deepEqual(readdirSync(pc.accounts, { recursive: true }), before);
  assert.equal(readFileSync(pc.path(GEAR), "utf8"), gearFile(1));
});

test("a Windows user without administrator rights, and what others can read", { skip, timeout: 300_000 }, async (t) => {
  // The task cannot run here, since this user is not signed in at the screen.
  // What needs rights is everything before that.
  const work = "C:\\plain-user-test";
  mkdirSync(work);
  copyFileSync(SCRIPT, join(work, "pc.ps1"));
  copyFileSync(fileURLToPath(new URL("plain-user.ps1", import.meta.url)), join(work, "plain-user.ps1"));
  execFileSync("icacls.exe", [work, "/grant", "Everyone:(OI)(CI)F"], { stdio: "ignore" });
  const site = await startStandIn();
  const pc = makePc();
  cleanUp.push(() => pc.remove(), () => site.close());
  pc.write(GEAR, gearFile(1));
  execFileSync("icacls.exe", [pc.root, "/grant", "Everyone:(OI)(CI)RX"], { stdio: "ignore" });
  const { text } = await powershell(["-File", fileURLToPath(new URL("as-plain-user.ps1", import.meta.url)), work, site.url, CODE, pc.game]);
  t.diagnostic(text);
  assert.match(text, /elevated: False\r?\n/);
  assert.match(text, /key read back: True\r?\n/);
  assert.match(text, /task: Limited Interactive (Ready|Running|Queued)\r?\n/);
  assert.match(text, /task disabled: Disabled\r?\n/);
  assert.match(text, /task gone: True\r?\n/);
  assert.match(text, /Not set up: Windows did not start the task/);
  assert.match(text, /left behind: 0\r?\n/);
  assert.match(text, /another user reads the key: CryptographicException/);
});
