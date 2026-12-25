// What a person pastes into PowerShell (ADR-016). Fetches the script from this
// site and runs it. Windows PowerShell 5.1 may not use TLS 1.2 unless told to.
// Kept without imports, so that the script's own tests on Windows can load it.

/** The site the script talks to when it is not told otherwise: $Site in pc.ps1. A test holds the two together. */
export const SCRIPT_DEFAULT_SITE = "https://wowforever.haynesnetwork.com";
export const SCRIPT_PATH = "/uploads/pc.ps1";
/** Where the installed script is, as PowerShell writes it. */
export const INSTALLED_SCRIPT = "$env:LOCALAPPDATA\\WowForeverUploads\\uploads.ps1";

function fromSite(site: string, rest: string): string {
  const other = site === SCRIPT_DEFAULT_SITE ? "" : ` -Site ${site}`;
  return `[Net.ServicePointManager]::SecurityProtocol = 'Tls12'; & ([scriptblock]::Create((irm ${site}${SCRIPT_PATH}))) ${rest}${other}`;
}

export const setupCommand = (site: string, code: string): string => fromSite(site, `setup ${code}`);
export const updateCommand = (site: string): string => fromSite(site, "update");
/** For a PC that is set up: status, send or remove. */
export const installedCommand = (command: "status" | "send" | "remove"): string => `powershell -ExecutionPolicy Bypass -File ${INSTALLED_SCRIPT} ${command}`;
