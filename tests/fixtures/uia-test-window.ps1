# A small window for the live bridge test. It logs what was really pressed and takes title and field changes from a file.
param([Parameter(Mandatory = $true)][string]$Folder)
Add-Type -AssemblyName System.Windows.Forms
$log = Join-Path $Folder 'pressed.log'
$command = Join-Path $Folder 'command.json'
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Doc A'
$form.Width = 420; $form.Height = 320
$top = 10
foreach ($name in @('Save as', 'Send', 'Open')) {
  $button = New-Object System.Windows.Forms.Button
  $button.Text = $name; $button.Top = $top; $button.Left = 10; $button.Width = 120
  $button.Add_Click({ param($sender) Add-Content -LiteralPath $log -Value $sender.Text })
  $form.Controls.Add($button); $top += 35
}
$body = New-Object System.Windows.Forms.TextBox
$body.AccessibleName = 'Body'; $body.Text = 'old'; $body.Top = $top; $body.Left = 10; $body.Width = 200
$form.Controls.Add($body); $top += 35
$hidden = New-Object System.Windows.Forms.TextBox
$hidden.AccessibleName = 'Field two'; $hidden.UseSystemPasswordChar = $true; $hidden.Text = 'topsecret'; $hidden.Top = $top; $hidden.Left = 10; $hidden.Width = 200
$form.Controls.Add($hidden)
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$timer.Add_Tick({
  if (Test-Path -LiteralPath $command) {
    try {
      $wanted = Get-Content -LiteralPath $command -Raw | ConvertFrom-Json
      $form.Text = $wanted.title; $body.Text = $wanted.body
      Remove-Item -LiteralPath $command
    } catch { }
  }
  Set-Content -LiteralPath (Join-Path $Folder 'state.json') -Value (@{ hwnd = [int64]$form.Handle; title = $form.Text; body = $body.Text; hidden = $hidden.Text } | ConvertTo-Json -Compress)
})
$timer.Start()
[System.Windows.Forms.Application]::Run($form)
