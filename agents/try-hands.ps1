# The practice window for agents/try-hands.mjs: one ordinary field, one password field and one button. Nothing is saved.
# ASCII only: Windows PowerShell 5.1 reads a script without a byte order mark in the local code page.
param([string]$Stop, [string]$Title, [string]$TextLabel, [string]$SecretLabel, [string]$ButtonLabel, [string]$DoneLabel)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$text = { param($code) [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($code)) }
$f = New-Object Windows.Forms.Form
$f.Text = & $text $Title; $f.StartPosition = 'Manual'; $f.ClientSize = New-Object Drawing.Size 640, 300; $f.BackColor = 'White'
$f.Font = New-Object Drawing.Font 'Segoe UI', 13; $f.FormBorderStyle = 'FixedDialog'; $f.MaximizeBox = $false
$area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$f.Left = $area.Left + [Math]::Max(0, [int](($area.Width - $f.Width) / 2)); $f.Top = $area.Top + 60
function Add-Label($words, $top) { $l = New-Object Windows.Forms.Label; $l.Text = & $text $words; $l.Left = 24; $l.Top = $top; $l.AutoSize = $true; $f.Controls.Add($l); return $l }
[void](Add-Label $TextLabel 18)
$a = New-Object Windows.Forms.TextBox; $a.Left = 24; $a.Top = 48; $a.Width = 590; $f.Controls.Add($a)
[void](Add-Label $SecretLabel 100)
$b = New-Object Windows.Forms.TextBox; $b.Left = 24; $b.Top = 130; $b.Width = 590; $b.UseSystemPasswordChar = $true; $f.Controls.Add($b)
$go = New-Object Windows.Forms.Button; $go.Text = & $text $ButtonLabel; $go.Left = 24; $go.Top = 190; $go.Width = 200; $go.Height = 48; $f.Controls.Add($go)
$say = New-Object Windows.Forms.Label; $say.Left = 244; $say.Top = 202; $say.AutoSize = $true; $say.ForeColor = 'DarkGreen'; $f.Controls.Add($say)
$script:clicked = 0
$go.Add_Click({ $script:clicked++; $say.Text = & $text $DoneLabel })
$at = { param($c) $p = $c.PointToScreen((New-Object Drawing.Point ([int]($c.Width / 3)), ([int]($c.Height / 2)))); @($p.X, $p.Y) }
$t = New-Object Windows.Forms.Timer; $t.Interval = 100
$t.Add_Tick({ if (Test-Path -LiteralPath $Stop) { $t.Stop(); [Console]::WriteLine((@{ text = $a.Text; secretLength = $b.Text.Length; clicked = $script:clicked } | ConvertTo-Json -Compress)); $f.Close() } })
$f.Add_Shown({ $t.Start(); $f.Activate()
  [Console]::WriteLine((@{ hwnd = [long]$f.Handle; pid = $PID; x = $f.Left; y = $f.Top; w = $f.Width; h = $f.Height; text = (& $at $a); secret = (& $at $b); button = (& $at $go) } | ConvertTo-Json -Compress)) })
[void]$f.ShowDialog()
