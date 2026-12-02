// Registers tillroll with Windows as two printers:
//   "tillroll"      an IPP printer. Programs draw each page and send it as an image,
//                   so every language and font prints exactly as it looks.
//   "tillroll raw"  a plain TCP printer for programs that send ESC/POS or PPLB themselves.
import { spawn } from 'node:child_process';

export const NAME = 'tillroll';
export const RAW_NAME = 'tillroll raw';
export const DEFAULT_DRIVER = 'Generic / Text Only';
// One port per number, e.g. "tillroll:9100". Older versions used plain "tillroll".
const portName = (port) => `tillroll:${Number(port)}`;
const IS_OUR_PORT = "($_ -eq 'tillroll' -or $_ -like 'tillroll:*')";

const quote = (s) => `'${s.replace(/['‘-‛]/g, '$&$&')}'`;

// The elevated window closes as soon as it finishes, so it reports through exit codes.
const PROBLEMS = {
  2: `another printer is already called "${NAME}" or "${RAW_NAME}". Rename or remove it first`,
  3: 'Windows could not find that printer driver',
  4: 'print jobs are still waiting in a tillroll queue. Print or cancel them first',
  6: 'Windows could not reach tillroll. Keep tillroll running while you add the printer',
};

// Only ever touch printers tillroll made: the raw one sits on a tillroll port, and the IPP
// one carries "tillroll at <address>" as its location, which tillroll itself reports.
// A removed printer can linger until Windows restarts and keep its port busy, so ports
// that cannot be removed yet are left; they are reused or cleared later.
const OURS = `$ipp = Get-Printer -Name ${quote(NAME)} -ErrorAction SilentlyContinue
$raw = Get-Printer -Name ${quote(RAW_NAME)} -ErrorAction SilentlyContinue
if ($ipp -and -not ($ipp.PortName | Where-Object { ${IS_OUR_PORT} }) -and $ipp.Location -notlike 'tillroll at *') { exit 2 }
if ($raw -and -not ($raw.PortName | Where-Object { ${IS_OUR_PORT} })) { exit 2 }
foreach ($p in @($ipp, $raw)) { if ($p -and @(Get-PrintJob -PrinterName $p.Name).Count) { exit 4 } }
foreach ($p in @($ipp, $raw)) { if ($p) { Remove-Printer -Name $p.Name } }
foreach ($old in @(Get-PrinterPort | Where-Object { $_.Name | Where-Object { ${IS_OUR_PORT} } })) { try { Remove-PrinterPort -Name $old.Name } catch {} }
`;

const wrap = (body) => `$ErrorActionPreference = 'Stop'
try {
${body}} catch { exit 1 }
exit 0
`;

export function installScript({ port, ippPort, driver = DEFAULT_DRIVER }) {
  return wrap(`try { if (-not (Get-PrinterDriver -Name ${quote(driver)} -ErrorAction SilentlyContinue)) { Add-PrinterDriver -Name ${quote(driver)} } } catch { exit 3 }
${OURS}if (-not (Get-PrinterPort -Name ${quote(portName(port))} -ErrorAction SilentlyContinue)) { Add-PrinterPort -Name ${quote(portName(port))} -PrinterHostAddress '127.0.0.1' -PortNumber ${Number(port)} }
Add-Printer -Name ${quote(RAW_NAME)} -DriverName ${quote(driver)} -PortName ${quote(portName(port))}
try { Add-Printer -Name ${quote(NAME)} -IppURL 'http://127.0.0.1:${Number(ippPort)}/ipp/print' } catch { exit 6 }
`);
}

export function uninstallScript() {
  return wrap(OURS);
}

const encode = (script) => Buffer.from(script, 'utf16le').toString('base64');

// Runs without blocking, so tillroll keeps printing while Windows waits for permission.
function powershell(script) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(script)], { windowsHide: true });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout }));
  });
}

export async function elevate(script) {
  const r = await powershell(`$ErrorActionPreference = 'Stop'
try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encode(script)}' } catch { exit 5 }
exit $p.ExitCode`);
  if (r.status === 5) throw new Error('Windows did not give permission, so nothing was changed');
  if (r.status !== 0) throw new Error(PROBLEMS[r.status] ?? 'Windows could not change the printer');
}

// Windows can make a new printer the default. The default belongs to the user, not
// to the elevated account, so it is read and put back without elevation.
export async function defaultPrinter() {
  return (await powershell(`Get-CimInstance Win32_Printer -Filter 'Default = TRUE' | ForEach-Object { $_.Name }
exit 0`)).stdout.trim() || null;
}

export function restoreDefaultScript(name) {
  return `$p = Get-CimInstance Win32_Printer | Where-Object { $_.Name -eq ${quote(name)} }
if ($p) { [void](Invoke-CimMethod -InputObject $p -MethodName SetDefaultPrinter) }
exit 0`;
}

export async function keepDefault(before) {
  if (before && (await defaultPrinter()) !== before) await powershell(restoreDefaultScript(before));
  return (await defaultPrinter()) === before;
}

// Reads back what Windows has, rather than trusting the exit code.
export async function installed() {
  const r = await powershell(`$raw = Get-Printer -Name ${quote(RAW_NAME)} -ErrorAction SilentlyContinue
$ipp = Get-Printer -Name ${quote(NAME)} -ErrorAction SilentlyContinue
if ($raw) { "raw|$((Get-PrinterPort -Name $raw.PortName).PortNumber)|$($raw.DriverName)" }
if ($ipp) { "ipp|$($ipp.Location)|$($ipp.PortName)" }
exit 0`);
  const found = { raw: null, ipp: null };
  for (const line of r.stdout.trim().split(String.fromCharCode(10))) {
    const [kind, a, b] = line.trim().split('|');
    if (kind === 'raw') found.raw = { port: Number(a), driver: b };
    // An old tillroll printer on the raw port is reported as needing a fix.
    if (kind === 'ipp') found.ipp = { port: Number(/^tillroll at [^:]+:(\d+)$/.exec(a)?.[1]) || null };
  }
  return found.raw || found.ipp ? found : null;
}

// Adds both printers, or moves them to new ports. Returns a note if the default printer changed.
export async function addPrinter({ port, ippPort, driver = DEFAULT_DRIVER }) {
  const before = await defaultPrinter();
  await elevate(installScript({ port, ippPort, driver }));
  const now = await installed();
  if (now?.raw?.port !== port || now.raw.driver !== driver || now.ipp?.port !== ippPort) throw new Error('Windows did not add the printers');
  if (before && !(await keepDefault(before))) return `Your default printer is no longer "${before}". Check it in Windows Settings.`;
  return null;
}

export async function removePrinter() {
  await elevate(uninstallScript());
  if (await installed()) throw new Error('Windows did not remove the printers');
}
