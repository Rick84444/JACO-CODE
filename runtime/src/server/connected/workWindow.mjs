// A glass window on this computer (never a raw terminal: it is sometimes the first thing a user meets) that shows every tool Aura and the connected chats use: what runs, what it
// printed and how it went (operator 2026-12-23: "everything that uses tools must run visibly, so I can verify it").
//
// The window shows, it does not run. The work goes through the same executors, rules and receipts as before, and the
// window reads what they recorded. Typing in it does nothing and closing it stops nothing. It never takes the keyboard:
// it opens without focus, so the person can keep writing in another program.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { redactTerminal } from '../mcp/auraTerminals.mjs';
import { readWork } from './workFeed.mjs';

const POLL_MS = 700, STARTING_MS = 15_000, ALIVE_MS = 4_000, QUIET_MS = 15 * 60_000, MAX_LINES = 40, MAX_LIVE_LINES = 400, MAX_LINE = 400, SCREEN_ROWS = 500, SCREEN_READ = 60, SCREEN_FIRST = 40;
const WORDS = {
  sv: { title: 'JACO - Aura arbetar', hint: 'Här ser du allt Aura kör. Fönstret visar bara: det du skriver här körs inte, och stänger du det fortsätter arbetet.',
    ok: 'klart', verified: 'klart och kontrollerat', unverified: 'klart, men inte kontrollerat', failed: 'misslyckades', unknown: 'okänt resultat, kontrollera', waiting: 'väntar på ditt godkännande', more: 'rader till visas inte', clicked: 'träffade', field: 'tangentbordet är i', PRESENT: 'texten finns i fältet', NOT_FOUND: 'texten syns inte i fältet', FIELD_CHANGED: 'fältet byttes under tiden', UNREADABLE: 'fältet går inte att läsa', SECRET_FIELD: 'hemligt fält, visas inte', check: 'Svaret stämmer med bevisen.', nocheck: 'Allt i svaret är inte bevisat.', stopped: 'Arbetet stannade' },
  en: { title: 'JACO - Aura is working', hint: 'Everything Aura runs is shown here. The window only shows: what you type is not run, and closing it does not stop the work.',
    ok: 'done', verified: 'done and checked', unverified: 'done, not checked', failed: 'failed', unknown: 'unknown outcome, check it', waiting: 'waiting for your approval', more: 'more lines not shown', clicked: 'hit', field: 'the keyboard is in', PRESENT: 'the text is in the field', NOT_FOUND: 'the text is not in the field', FIELD_CHANGED: 'the field changed meanwhile', UNREADABLE: 'the field cannot be read', SECRET_FIELD: 'secret field, not shown', check: 'The answer matches the proof.', nocheck: 'Not everything in the answer is proven.', stopped: 'The work stopped' },
};

// ASCII only: Windows PowerShell 5.1 reads a script without a byte order mark in the local code page. All text comes from the feed.
// Glass, never a raw console (Dick 2026-12-23: the terminal window is sometimes the first thing a user meets).
// Same protocol as before: feed/alive/closed files, linger, owner death, read-only, opens without taking focus.
export const VIEWER = String.raw`param([string]$Feed, [int]$Owner = 0, [int]$Linger = 6)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class JacoShow { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd); [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int val, int size); }'
$utf8 = New-Object Text.UTF8Encoding $false
$alive = "$Feed.alive"; $closed = "$Feed.closed"
$ink = @{ note = '#8A94A6'; say = '#FFFFFF'; cmd = '#7CC4FF'; out = '#C9D4E3'; ok = '#4ADE80'; warn = '#FACC15'; bad = '#F87171' }
$form = New-Object Windows.Forms.Form
$form.Text = 'JACO'
$form.Size = New-Object Drawing.Size 900, 560
$form.MinimumSize = New-Object Drawing.Size 520, 320
$form.BackColor = [Drawing.ColorTranslator]::FromHtml('#000000')
$form.ForeColor = [Drawing.ColorTranslator]::FromHtml('#E8EEF6')
$form.Font = New-Object Drawing.Font 'Segoe UI', 10
$form.StartPosition = 'Manual'
$area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$form.Location = New-Object Drawing.Point ([Math]::Max($area.Left, $area.Right - 924)), ([Math]::Max($area.Top, $area.Bottom - 584))
$header = New-Object Windows.Forms.Panel
$header.Dock = 'Top'; $header.Height = 38; $header.BackColor = [Drawing.Color]::Black
$head = New-Object Windows.Forms.Label
$head.Dock = 'Fill'; $head.Padding = New-Object Windows.Forms.Padding 8, 9, 8, 0
$head.Font = New-Object Drawing.Font 'Segoe UI Semibold', 12
$head.ForeColor = [Drawing.ColorTranslator]::FromHtml('#FFFFFF')
$head.Text = 'JACO'
$logo = New-Object Windows.Forms.PictureBox
$logo.Dock = 'Left'; $logo.Width = 110; $logo.SizeMode = 'Zoom'
$logoFile = Join-Path $PSScriptRoot 'jaco-logo.png'
try {
  if (Test-Path -LiteralPath $logoFile) { $logo.Image = [Drawing.Image]::FromFile($logoFile); $header.Controls.Add($head); $header.Controls.Add($logo) }
  else { $header.Controls.Add($head) }
} catch { $header.Controls.Add($head) }
$box = New-Object Windows.Forms.RichTextBox
$box.Dock = 'Fill'; $box.ReadOnly = $true; $box.TabStop = $false
$box.BorderStyle = 'None'; $box.BackColor = [Drawing.ColorTranslator]::FromHtml('#000000')
$box.ForeColor = [Drawing.ColorTranslator]::FromHtml('#C9D4E3')
$box.Font = New-Object Drawing.Font 'Segoe UI', 10
$box.DetectUrls = $false
$box.Font = New-Object Drawing.Font 'Consolas', 10
$form.Controls.Add($box); $form.Controls.Add($header)
$stream = New-Object IO.FileStream $Feed, 'Open', 'Read', 'ReadWrite, Delete'
$script:open = 0; $script:quiet = [Diagnostics.Stopwatch]::StartNew(); $script:beat = [Diagnostics.Stopwatch]::StartNew()
$script:pending = ''
[IO.File]::WriteAllText($alive, '1')
function Add-Row($row) {
  if ($row.k -eq 'title') { $form.Text = [string]$row.t; $head.Text = [string]$row.t; return }
  if ($row.k -eq 'cmd') { $script:open++ } elseif ($row.end) { $script:open-- }
  $hex = $ink[[string]$row.k]; if (-not $hex) { $hex = '#C9D4E3' }
  $box.SelectionStart = $box.TextLength; $box.SelectionLength = 0
  $box.SelectionColor = [Drawing.ColorTranslator]::FromHtml($hex)
  $prefix = ''; if ($row.p) { $prefix = [string]$row.p }
  $box.AppendText($prefix + [string]$row.t + [Environment]::NewLine)
  $box.SelectionStart = $box.TextLength; $box.ScrollToCaret()
}
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 60
$timer.Add_Tick({
  if ($script:beat.ElapsedMilliseconds -gt 1000) { [IO.File]::WriteAllText($alive, '1'); $script:beat.Restart() }
  $avail = $stream.Length - $stream.Position
  if ($avail -gt 0) {
    $buf = New-Object byte[] $avail
    $read = $stream.Read($buf, 0, $avail)
    if ($read -gt 0) {
      $script:pending += $utf8.GetString($buf, 0, $read)
      while ($script:pending.Contains([char]10)) {
        $cut = $script:pending.IndexOf([char]10)
        $line = $script:pending.Substring(0, $cut).TrimEnd([char]13)
        $script:pending = $script:pending.Substring($cut + 1)
        if ($line.Trim()) {
          $row = $null; try { $row = $line | ConvertFrom-Json } catch { }
          if ($null -ne $row) { $script:quiet.Restart(); Add-Row $row }
        }
      }
    }
  } else {
    $gone = $Owner -gt 0 -and -not (Get-Process -Id $Owner)
    if ($gone -or ($script:open -le 0 -and $script:quiet.Elapsed.TotalSeconds -ge $Linger)) { $form.Close() }
  }
})
$timer.Start()
$form.CreateControl()
$dark = 1; [void][JacoShow]::DwmSetWindowAttribute($form.Handle, 20, [ref]$dark, 4)
[void][JacoShow]::ShowWindow($form.Handle, 4)
[Windows.Forms.Application]::Run($form)
$timer.Stop(); $stream.Close(); if ($logo.Image) { $logo.Image.Dispose() }
[IO.File]::WriteAllText($closed, '1')
Remove-Item -LiteralPath $alive, $Feed -Force
`;
// Window style 0: the PowerShell host never shows; the glass form shows itself without activating (SW_SHOWNOACTIVATE).
export const OPENER = `Dim a : Set a = WScript.Arguments
CreateObject("WScript.Shell").Run "powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & a(0) & Chr(34) & " -Feed " & Chr(34) & a(1) & Chr(34) & " -Owner " & a(2), 0, False
`;

// Nothing in the text may steer the terminal: no escape codes, no control characters, no reversed writing.
export const plainText = value => redactTerminal(String(value ?? '').replace(/\r\n?/g, '\n'))
  .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\t/g, '  ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
const textOf = result => typeof result?.output === 'string' ? result.output : Array.isArray(result?.content) ? result.content.filter(c => c?.type === 'text').map(c => c.text).join('\n') : '';
const stateOf = result => result?.isError === true || result?.success === false || ['FAILED', 'REJECTED'].includes(result?.status) ? 'failed'
  : result?.verified === true ? 'verified' : ['PENDING_APPROVAL', 'RUNNING'].includes(result?.status) ? 'waiting' : result?.status === 'UNKNOWN' || result?.outcomeUnknown === true ? 'unknown' : 'ok';
const oneLine = value => plainText(value).replace(/\s+/g, ' ').trim();

export const workWindowEnabled = (env = process.env, platform = process.platform) =>
  platform === 'win32' && env.JACO_VISIBLE_WORK !== '0' && (env.JACO_VISIBLE_WORK === '1' || env.JACO_START_MODE === 'production');

// Whole lines as they are printed. A private key is held back until its last line, so it is hidden as one piece.
function lineReader(show) {
  const decoder = new StringDecoder('utf8');
  let held = '';
  const pass = text => { const lines = plainText(text).split('\n').map(line => line.trimEnd()).filter(Boolean); if (lines.length) show(lines); };
  return {
    push(chunk) {
      held += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      const key = held.search(/-----BEGIN [A-Z ]*PRIVATE KEY-----(?![\s\S]*-----END [A-Z ]*PRIVATE KEY-----)/);
      const upTo = held.lastIndexOf('\n', key < 0 ? Infinity : key) + 1;
      // A line without an end, or a key without one, never grows without limit: it is dropped, not shown in pieces.
      if (!upTo) { if (held.length > 100_000) held = ''; return; }
      const ready = held.slice(0, upTo);
      held = held.slice(upTo);
      pass(ready);
    },
    end() { held += decoder.end(); pass(held); held = ''; },
  };
}

export function createWorkWindow({ bus, dir, enabled = workWindowEnabled(), language = () => 'en', secrets = () => [], pid = process.pid, now = Date.now, spawnImpl = spawn, logoPath = null }) {
  let feed = null, openedAt = 0, quietUntil = 0, count = 0, cursor = null, timer = null;
  // The latest rows, in memory only, for the person's own JACO Link page. The numbers keep rising when JACO restarts.
  const screen = []; let row = now();
  const words = () => WORDS[language() === 'sv' ? 'sv' : 'en'];
  // Same real child output, with known runtime credentials masked before rendering.
  const safe = value => {
    let text=String(value??'');
    try {
      const known=[...new Set(secrets().flatMap(s=>typeof s==='string'?s.split(/\r?\n/).filter(Boolean):[]))].sort((a,b)=>b.length-a.length);
      for(const secret of known)text=text.split(secret).join('[secret]');
    }catch{/* pattern-based redaction remains */}
    return plainText(text);
  };
  const exists = file => { try { return fs.statSync(file); } catch { return null; } };

  function isOpen() {
    if (!feed || exists(feed + '.closed')) return false;
    const beat = exists(feed + '.alive');
    if (beat) { if (now() - beat.mtimeMs < ALIVE_MS) return true; }
    else if (now() - openedAt < STARTING_MS) return true;
    // It stopped without saying goodbye: the person closed it. Leave them in peace for a while.
    if (beat) quietUntil = now() + QUIET_MS;
    for (const end of ['', '.alive', '.closed']) fs.rmSync(feed + end, { force: true });
    feed = null;
    return false;
  }
  function write(rows) {
    for (const { k, p, t, end } of rows) screen.push({ n: ++row, k, ...(p ? { p } : {}), t, ...(end ? { end } : {}) });
    if (screen.length > SCREEN_ROWS) screen.splice(0, screen.length - SCREEN_ROWS);
    if (!enabled || !rows.length) return false;
    try {
      const text = rows.map(row => JSON.stringify(row) + '\n').join('');
      if (isOpen()) { fs.appendFileSync(feed, text); return true; }
      if (now() < quietUntil) return false;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const viewer = path.join(dir, 'show-work.ps1'), opener = path.join(dir, 'open-window.vbs');
      fs.writeFileSync(viewer, VIEWER); fs.writeFileSync(opener, OPENER);
      // The exact shipped branding asset, not a second or downloaded logo.
      try { if (logoPath && fs.lstatSync(logoPath).isFile()) fs.copyFileSync(logoPath, path.join(dir,'jaco-logo.png')); } catch { /* text fallback */ }
      feed = path.join(dir, `work-${pid}-${++count}.jsonl`);
      for (const end of ['.alive', '.closed']) fs.rmSync(feed + end, { force: true });
      fs.writeFileSync(feed, [{ k: 'title', t: words().title }, { k: 'note', t: words().hint }, { k: 'note', t: '' }].map(row => JSON.stringify(row) + '\n').join('') + text, { mode: 0o600 });
      openedAt = now();
      const child = spawnImpl('wscript.exe', ['//B', '//Nologo', opener, viewer, feed, String(pid)], { windowsHide: true, stdio: 'ignore', detached: true });
      child.on?.('error', () => { quietUntil = now() + QUIET_MS; });
      child.unref?.();
      return true;
    } catch { return false; } // The work matters more than the picture of it.
  }
  const started = (who, tool, target = '') => ({ k: 'cmd', p: `${oneLine(safe(who)).slice(0, 24)} > `, t: [oneLine(tool), oneLine(safe(target))].filter(Boolean).join(' ').slice(0, MAX_LINE) });
  const printed = value => {
    const lines = safe(value).split('\n').map(line => line.trimEnd()).filter(Boolean), left = lines.length - MAX_LINES;
    return [...lines.slice(0, MAX_LINES).map(line => ({ k: 'out', t: '  ' + line.slice(0, MAX_LINE) })), ...(left > 0 ? [{ k: 'note', t: `  ... ${left} ${words().more}` }] : [])];
  };
  const ended = (tool, state, exitCode) => ({ k: ['ok', 'verified'].includes(state) ? 'ok' : state === 'failed' ? 'bad' : 'warn', end: true,
    t: `  = ${oneLine(tool).slice(0, 60)}: ${words()[state] || words().unknown}${Number.isInteger(exitCode) ? ` (exit ${exitCode})` : ''}` });

  const effect = e => !e ? [] : [e.clicked && `${words().clicked}: ${e.clicked}`, e.field && `${words().field}: ${e.field}`, e.text && words()[e.text]].filter(Boolean).map(text => ({ k: text === words().NOT_FOUND ? 'warn' : 'out', t: '  ' + oneLine(text).slice(0, MAX_LINE) }));

  function missions() {
    const read = readWork({ bus, after: cursor, secrets: secrets(), output: true });
    cursor = read.cursor;
    const rows = [];
    for (const item of read.items) {
      if (item.kind === 'start') { if (item.say) rows.push({ k: 'say', t: '' }, { k: 'say', t: 'Aura: ' + oneLine(item.say) }); rows.push(started('aura', item.tool, item.target)); }
      else if (item.kind === 'result') rows.push(...printed(item.output), ...effect(item.effect), ended(item.tool, item.state, item.exitCode));
      else if (item.kind === 'answer' && item.say) rows.push({ k: 'say', t: '' }, { k: 'say', t: 'Aura: ' + oneLine(item.say).slice(0, 1200) });
      else if (item.kind === 'check') rows.push({ k: item.state === 'verified' ? 'ok' : 'warn', t: item.state === 'verified' ? words().check : words().nocheck });
      else if (item.kind === 'stopped') rows.push({ k: 'warn', t: `${words().stopped}: ${oneLine(item.say)}` });
    }
    write(rows);
  }
  return {
    start() {
      if (!enabled || timer) return;
      try { cursor = readWork({ bus }).cursor; } catch { cursor = null; }
      timer = setInterval(() => { try { missions(); } catch { /* the next look continues from the same place */ } }, POLL_MS);
      timer.unref?.();
    },
    stop() { clearInterval(timer); timer = null; },
    look: missions,
    /** The same rows as the window, after a number. Without one: the latest. Reading also looks for new mission steps. */
    screen(after = null) {
      if (cursor === null) { try { cursor = readWork({ bus }).cursor; } catch { /* next time */ } }
      else try { missions(); } catch { /* the next look continues from the same place */ }
      const rows = Number.isSafeInteger(after) ? screen.filter(r => r.n > after).slice(0, SCREEN_READ) : screen.slice(-SCREEN_FIRST);
      return { cursor: rows.at(-1)?.n ?? (Number.isSafeInteger(after) ? after : row), rows };
    },
    /** One tool in a chat answer: Aura's reading tools have no mission event. */
    chatStep({ name, state }) { return write(state === 'running' ? [started('aura', name)] : [ended(name, state)]); },
    /** Shows a tool while it runs, and what it prints line by line when the tool reports it. The result and the error pass through untouched, whatever happens to the window. */
    async during(who, tool, target, run) {
      write([started(who, tool, target)]);
      let live = 0;
      const lines = lineReader(list => {
        const room = Math.max(0, MAX_LIVE_LINES - live), rows = list.slice(0, room).map(line => ({ k: 'out', t: '  ' + safe(line).slice(0, MAX_LINE) }));
        live += list.length;
        write(rows);
      });
      const print = chunk => { try { lines.push(chunk); } catch { /* display only */ } };
      // The executor emits this only after a real child-process spawn.
      const processStarted = info => {
        if (Number.isSafeInteger(info?.pid) && info.pid>0 && typeof info?.program==='string' && /^[A-Za-z0-9._-]{1,60}$/.test(info.program))
          write([{k:'note',t:'  '+info.program+'  PID '+info.pid}]);
      };
      const rest = value => { lines.end(); return live ? (live > MAX_LIVE_LINES ? [{ k: 'note', t: `  ... ${live - MAX_LIVE_LINES} ${words().more}` }] : []) : printed(value); };
      try {
        const result = await run(print, processStarted);
        try { write([...rest(textOf(result)), ended(tool, stateOf(result), result?.exitCode)]); } catch { /* display only */ }
        return result;
      } catch (error) {
        try { lines.end(); } catch { /* display only */ }
        write([...printed(error?.message || error), ended(tool, 'failed')]);
        throw error;
      }
    },
  };
}
