// For tests only: runs apps/web/public/uploads/pc.ps1 on a made-up PC, against
// a stand-in for the site. Works on Linux with PowerShell 7 and on Windows with
// either PowerShell. The scheduled task and, on Linux, Windows' data protection
// are replaced by stand-ins here; windows.test.js tries the real thing.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { delimiter, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

export const SCRIPT = fileURLToPath(new URL("../../apps/web/public/uploads/pc.ps1", import.meta.url));

/** Which PowerShell: PC_POWERSHELL, or `pwsh` from the PATH. Null when there is none. CI must have one. */
export function findPowerShell() {
  if (process.env.PC_POWERSHELL) return process.env.PC_POWERSHELL;
  const name = process.platform === "win32" ? "pwsh.exe" : "pwsh";
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (folder && statSync(join(folder, name), { throwIfNoEntry: false })?.isFile()) return join(folder, name);
  }
  if (process.env.CI) throw new Error("PowerShell is missing, so the script for PCs would go untested.");
  return null;
}

/** Runs PowerShell and gives back everything it printed. */
export function powershell(args, env = {}) {
  return new Promise((resolve, reject) => {
    // Each PowerShell makes its own PSModulePath. One inherited from the other kind breaks it.
    const own = Object.fromEntries(Object.entries({ ...process.env, ...env }).filter(([name]) => name.toLowerCase() !== "psmodulepath"));
    const child = spawn(findPowerShell(), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args], { env: own, stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (piece) => (text += piece));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, text }));
  });
}

const quoted = (text) => `'${text.replaceAll("'", "''")}'`;

/** What stands in for Windows. The "task" is a list of what was asked of it. */
const STAND_INS = `
Set-StrictMode -Version 1
function Test-Windows { $true }
function Test-Elevated { $false }
function Get-InstalledGames { Join-Path $env:MADE_UP_GAME '_retail_' }
$Task = New-Object Collections.ArrayList
function Register-Watcher { [void]$Task.Add('registered'); Save 'running.json' @{ id = $PID; started = "$((Get-Process -Id $PID).StartTime.ToFileTimeUtc())" } }
function Stop-Watcher { [void]$Task.Add('stopped') }
function Unregister-Watcher { [void]$Task.Add('unregistered') }
function Test-TaskReady { $true }
function Disable-Watcher { [void]$Task.Add('disabled') }
if ($PSVersionTable.Platform -eq 'Unix') {
  function Protect-Key($key) { "protected:$([Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes($key)))" }
  function Unprotect-Key($text) { [Text.Encoding]::ASCII.GetString([Convert]::FromBase64String($text.Substring(10))) }
}
function Look { Invoke-Look $m $false }
$m = @{}
`;

export function makePc() {
  // Written out: Windows gives the temporary folder in its short form, RUNNER~1.
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), "made-up-pc-"));
  const local = join(root, "Local App Data");
  const game = join(root, "Games", "World of Warcraft");
  const accounts = join(game, "_forever_", "WTF", "Account");
  const base = join(local, "WowForeverUploads");
  mkdirSync(local);
  mkdirSync(accounts, { recursive: true });
  let clock = Date.now() / 1000 - 10_000;
  const read = (name) => readFileSync(join(base, name), "utf8");
  return {
    root,
    local,
    game,
    accounts,
    base,
    env: { LOCALAPPDATA: local, MADE_UP_GAME: game },
    /** Where the game writes an account's file. */
    path: (file, account = "MADEUP#1") => join(accounts, account, "SavedVariables", file),
    /** What the game does at logout. Every write has a time of its own. */
    write(file, text, account = "MADEUP#1") {
      const path = this.path(file, account);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
      utimesSync(path, (clock += 10), clock);
    },
    /** Loads the script with the stand-ins, then runs `code`. Answers with what was printed. */
    async run(code, { site, command = "" } = {}) {
      const path = join(root, `run-${++runs}.ps1`);
      writeFileSync(path, `. ${quoted(SCRIPT)} ${command} ${site ? `-Site ${quoted(site)}` : ""}\n${STAND_INS}\n${code}\n`);
      const { text } = await powershell(["-File", path], this.env);
      return text.replaceAll("\r\n", "\n").trim();
    },
    setUp(site, extra = "") {
      return this.run(`Invoke-Setup\n${extra}`, { site: site.url, command: `setup ${site.code}` });
    },
    settings: () => JSON.parse(read("settings.json")),
    log: () => read("log.txt"),
    files: () => readdirSync(base).sort(),
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}
let runs = 0;

export const CODE = "MADE1-UPC0D-EMADE-1UPC0-DEMAD";
const KEY = `wowpc_${"made-up-key".padEnd(43, "x")}`;

/** Answers like the site and remembers every request. `plan` holds answers to give before the usual ones. */
export async function startStandIn() {
  const site = { code: CODE, key: KEY, requests: [], plan: [], url: "", port: 0, close: () => {} };
  const server = createServer((req, res) => {
    const parts = [];
    req.on("data", (d) => parts.push(d));
    req.on("end", () => {
      const sent = Buffer.concat(parts);
      const secret = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      site.requests.push({ method: req.method, path: req.url, secret, version: req.headers["x-script-version"], body: sent[0] === 0x1f ? gunzipSync(sent).toString("latin1") : sent.toString("latin1") });
      if (req.url === "/uploads/pc.ps1") return res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(readFileSync(SCRIPT));
      const [status, body, headers = {}] = site.plan.shift() ?? usual(req, secret);
      res.writeHead(status, { "content-type": "application/json", ...headers }).end(typeof body === "string" ? body : JSON.stringify(body));
    });
  });
  const usual = (req, secret) => {
    if (req.url === "/uploads/pc") {
      if (secret !== site.code) return [404, { error: "bad_code", message: "This setup command is wrong, was used or ran out." }];
      site.code = "";
      return [200, { key: site.key, name: "Made-up PC", person: "Test Member", market: "US Normal Alliance" }];
    }
    if (secret !== site.key) return [401, { error: "bad_key", message: "This PC's key is wrong or was removed." }];
    return req.method === "GET" ? [200, { status: "ready" }] : [200, { status: "stored", reason: null, message: null }];
  };
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  site.port = server.address().port;
  site.url = `http://127.0.0.1:${site.port}`;
  site.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  /** The files sent so far. */
  site.sent = () => site.requests.filter((r) => r.method === "PUT");
  return site;
}

// --- made-up files, written the way the game writes them ----------------------

export const gearFile = (savedAt) => `\r\nGearLedgerDB = {\r\n\t["characters"] = {\r\n\t\t["Player-1-0000000A"] = {\r\n\t\t\t["name"] = "Secretname",\r\n\t\t},\r\n\t},\r\n\t["format"] = 1,\r\n\t["savedAt"] = ${savedAt},\r\n}\r\n`;

/** `fullScans`: when each auction house was last scanned whole. `rope` stands for the listings. */
export const scanFile = (fullScans, { searchedAt = 0, brokenOff = false, rope = "return {}" } = {}) =>
  `\r\nAucScanData = {\r\n\t["Version"] = 1.4,\r\n\t["scans"] = {\r\n${fullScans
    .map(
      (at, i) =>
        `\t\t["_House${i}"] = {\r\n\t\t\t["ropes"] = {\r\n\t\t\t\t"${rope}",\r\n\t\t\t},\r\n\t\t\t["scanstats"] = {\r\n${at === null ? "" : `\t\t\t\t["LastFullScan"] = ${at},\r\n`}\t\t\t\t["LastScan"] = ${searchedAt},\r\n` +
        `\t\t\t\t[0] = {\r\n\t\t\t\t\t["endTime"] = ${searchedAt},\r\n\t\t\t\t\t["wasIncomplete"] = ${brokenOff},\r\n\t\t\t\t},\r\n\t\t\t},\r\n\t\t},\r\n`,
    )
    .join("")}\t},\r\n}\r\n`;
