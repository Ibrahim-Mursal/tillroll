// Registers tillroll as a Windows printer, so any program can pick it from its
// printer list. Windows sends each job to the printer port over TCP.
import { spawnSync } from 'node:child_process';

export const NAME = 'tillroll';
export const DEFAULT_DRIVER = 'Generic / Text Only';

const quote = (s) => `'${s.replace(/['‘-‛]/g, '$&$&')}'`;

// The elevated window closes as soon as it finishes, so it reports through exit codes.
const PROBLEMS = {
  2: `another printer is already called "${NAME}". Rename or remove it first`,
  3: 'Windows could not find that printer driver',
  4: `print jobs are still waiting in the "${NAME}" queue. Print or cancel them first`,
};

// Only ever touch a printer that sits on our own port.
const FOREIGN = `$p = Get-Printer -Name ${quote(NAME)} -ErrorAction SilentlyContinue
if ($p -and $p.PortName -ne ${quote(NAME)}) { exit 2 }
if ($p -and @(Get-PrintJob -PrinterName ${quote(NAME)}).Count) { exit 4 }
if ($p) { Remove-Printer -Name ${quote(NAME)} }
$old = Get-PrinterPort -Name ${quote(NAME)} -ErrorAction SilentlyContinue
`;

const wrap = (body) => `$ErrorActionPreference = 'Stop'\ntry {\n${body}} catch { exit 1 }\nexit 0\n`;

export function installScript({ port, driver = DEFAULT_DRIVER }) {
  return wrap(`try { if (-not (Get-PrinterDriver -Name ${quote(driver)} -ErrorAction SilentlyContinue)) { Add-PrinterDriver -Name ${quote(driver)} } } catch { exit 3 }
${FOREIGN}if ($old) { Remove-PrinterPort -Name ${quote(NAME)} }
Add-PrinterPort -Name ${quote(NAME)} -PrinterHostAddress '127.0.0.1' -PortNumber ${Number(port)}
Add-Printer -Name ${quote(NAME)} -DriverName ${quote(driver)} -PortName ${quote(NAME)}
`);
}

export function uninstallScript() {
  return wrap(`${FOREIGN}if ($old) { Remove-PrinterPort -Name ${quote(NAME)} }
`);
}

const encode = (script) => Buffer.from(script, 'utf16le').toString('base64');
const powershell = (script) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(script)], { encoding: 'utf8', windowsHide: true });

export function elevate(script) {
  const r = powershell(`$ErrorActionPreference = 'Stop'
try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encode(script)}' } catch { exit 5 }
exit $p.ExitCode`);
  if (r.error) throw r.error;
  if (r.status === 5) throw new Error('Windows did not give permission, so nothing was changed');
  if (r.status !== 0) throw new Error(PROBLEMS[r.status] ?? 'Windows could not change the printer');
}

// Windows can make a new printer the default. The default belongs to the user, not
// to the elevated account, so it is read and put back without elevation.
export function defaultPrinter() {
  return powershell(`Get-CimInstance Win32_Printer -Filter 'Default = TRUE' | ForEach-Object { $_.Name }
exit 0`).stdout?.trim() || null;
}

export function restoreDefaultScript(name) {
  return `$p = Get-CimInstance Win32_Printer | Where-Object { $_.Name -eq ${quote(name)} }
if ($p) { [void](Invoke-CimMethod -InputObject $p -MethodName SetDefaultPrinter) }
exit 0`;
}

export function keepDefault(before) {
  if (before && defaultPrinter() !== before) powershell(restoreDefaultScript(before));
  return defaultPrinter() === before;
}

// Reads back what Windows has, rather than trusting the exit code.
export function installed() {
  const r = powershell(`$p = Get-Printer -Name ${quote(NAME)} -ErrorAction SilentlyContinue
if ($p) { "$($p.PortName)|$((Get-PrinterPort -Name $p.PortName).PortNumber)|$($p.DriverName)" }
exit 0`);
  const [portName, port, driver] = r.stdout?.trim().split('|') ?? [];
  return portName ? { portName, port: Number(port), driver } : null;
}
