import { auraLegacyStateRoot } from '../../runtime/src/lib/auraLegacyStatePath.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configuration, serviceEnvironment } from '../../agents/lib/local-stack.mjs';

test('packaged Windows product writes runtime state to user data, not Program Files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-win-product-'));
  try {
    const installRoot = path.join(dir, 'Program Files', 'JACO CODE');
    const dataRoot = path.join(dir, 'Users', 'operator', 'AppData', 'Local', 'JACO');
    const runtime = path.join(installRoot, 'runtime');
    fs.mkdirSync(runtime, { recursive: true });
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(path.join(runtime, 'server.ts'), '// /api/runtime/identity');
    fs.writeFileSync(path.join(runtime, 'package.json'), JSON.stringify({ version: '0.22.0' }));
    fs.writeFileSync(path.join(dataRoot, '.env'), 'JACO_GATEWAY_TOKEN=very_long_unique_token_for_test_000001\nJACO_START_MODE=production\n');
    fs.mkdirSync(path.join(runtime, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(runtime, 'dist', 'index.html'), 'GUI');
    fs.writeFileSync(path.join(runtime, 'dist', 'server.cjs'), 'server');
    const config = configuration(installRoot, { JACO_DATA_DIR: dataRoot, JACO_MODEL_PROVIDER: 'aura' });
    assert.equal(config.dataRoot, dataRoot);
    assert.equal(config.root, installRoot);
    assert.equal(config.env.GATEWAY_TOKEN, 'very_long_unique_token_for_test_000001');
    assert.equal(config.production, true);
    assert.equal(serviceEnvironment(config, 'runtime').JACO_WORKSPACE_ROOT, dataRoot);
    assert.equal(serviceEnvironment(config, 'workplace').JACO_WORKSPACE_ROOT, dataRoot);
    assert.equal(config.env.JACO_RELEASE_ROOT, runtime);
    assert.equal(config.env.JACO_INSTALL_ROOT, installRoot);
    assert.equal(serviceEnvironment(config, 'workplace').JACO_INSTALL_ROOT, installRoot);
    assert.equal(config.env.JACO_PLANNER_CHOICE_FILE, path.join(dataRoot, '.jaco', 'state', 'provider-preference.json'));
    // The installed user must be able to select a model without writing to Program Files.
    fs.mkdirSync(path.dirname(config.env.JACO_PLANNER_CHOICE_FILE), { recursive: true });
    fs.writeFileSync(config.env.JACO_PLANNER_CHOICE_FILE, '{}');
    assert.equal(fs.readFileSync(config.env.JACO_PLANNER_CHOICE_FILE, 'utf8'), '{}');
    assert.ok(!fs.existsSync(path.join(installRoot, '.env')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('unpackaged checkout preserves legacy root layout for existing Windows and Android runtimes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-dev-checkout-'));
  try {
    const runtime = path.join(dir, 'runtime');
    fs.mkdirSync(runtime);
    fs.writeFileSync(path.join(runtime, 'server.ts'), '// /api/runtime/identity');
    fs.writeFileSync(path.join(runtime, 'package.json'), JSON.stringify({ version: '0.22.0' }));
    const config = configuration(dir, { JACO_GATEWAY_TOKEN: 'local_gate_token_which_is_long_enough', JACO_MODEL_PROVIDER: 'aura' });
    assert.equal(config.dataRoot, dir);
    assert.equal(serviceEnvironment(config, 'runtime').JACO_WORKSPACE_ROOT, undefined);
    assert.equal(serviceEnvironment(config, 'workplace').JACO_WORKSPACE_ROOT, dir);
    assert.equal(config.env.JACO_PLANNER_CHOICE_FILE, path.join(runtime, '.jaco', 'state', 'provider-preference.json'));
    assert.equal(config.env.JACO_INSTALL_ROOT, dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});


test('Windows setup publishing: stable is released only from a tag; a changed preview version from main publishes a pre-release', () => {
  const workflow = fs.readFileSync(new URL('../../.github/workflows/jaco-windows-release.yml', import.meta.url), 'utf8');
  assert.match(workflow, /publish-github-release:[\s\S]*?startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main' && needs\.windows-setup\.outputs\.version_changed == 'true' && needs\.windows-setup\.outputs\.channel == 'preview'/);
  assert.doesNotMatch(workflow, /release_missing/);
  assert.match(workflow, /WINDOWS_STABLE_CODESIGN_REQUIRED/);
  assert.match(workflow, /WINDOWS_STABLE_UPDATE_SIGNING_REQUIRED/);
  assert.match(workflow, /--require-pinned-key/);
  assert.match(workflow, /make_latest: \$\{\{ needs\.windows-setup\.outputs\.channel == 'stable' \}\}/);
});

test('Windows packaged boot validates its own runtime version and runs Aura capability acceptance', () => {
  const workflow = fs.readFileSync(new URL('../../.github/workflows/jaco-windows-release.yml', import.meta.url), 'utf8');
  assert.match(workflow, /\$expectedRuntimeVersion = \(Get-Content \(Join-Path \$installDir 'runtime\/package\.json'\)/);
  assert.match(workflow, /\$identity\.version -eq \$expectedRuntimeVersion/);
  assert.doesNotMatch(workflow, /\$identity\.version -eq '0\.22\.0'/);
  assert.match(workflow, /tests\/nova\/capability-recovery\.test\.mjs/);
  assert.match(workflow, /tests\/nova\/agent-loop\.test\.mjs/);
});

test('installed Workplace runs supervised executables from the immutable installation', () => {
  const source = fs.readFileSync(new URL('../../gateway/src/workplace/workplace-server.mjs', import.meta.url), 'utf8');
  assert.match(source, /const EXECUTION_ROOT = resolve\(process\.env\.JACO_INSTALL_ROOT \|\| process\.cwd\(\)\)/);
  assert.match(source, /createWorkplaceAgentSupervisor\(\{ root: EXECUTION_ROOT, env: process\.env \}\)/);
});

test('Windows installation smoke validates the packaged runtime identity, not a fixed historical version', () => {
  const workflow = fs.readFileSync(new URL('../../.github/workflows/jaco-windows-release.yml', import.meta.url), 'utf8');
  assert.ok(workflow.includes("$expectedRuntimeVersion = (Get-Content (Join-Path $installDir 'runtime/package.json') -Raw | ConvertFrom-Json).version"));
  assert.ok(workflow.includes('$identity.version -eq $expectedRuntimeVersion'));
  assert.ok(!workflow.includes("$identity.version -eq '0.22.0'"));
  assert.ok(workflow.includes('INSTALLED_RUNTIME_VERSION_INVALID'));
  // A Windows product release can differ from the version of the embedded runtime.
  assert.ok(workflow.includes('Get-Content windows/product/version.json'));
});

test('Windows setup registers a per-user autostart guardian through the immutable product payload', () => {
  const setup=fs.readFileSync(new URL('../../windows/product/JACO.iss',import.meta.url),'utf8');
  const bridge=fs.readFileSync(new URL('../../windows/product/JACO-guardian-launch.vbs',import.meta.url),'utf8');
  assert.match(setup,/Source: "\{#SourcePath\}JACO-guardian-launch\.vbs"; DestDir: "\{app\}\\windows\\product"/);
  assert.match(setup,/\{userstartup\}\\JACO Health Guardian/);
  assert.match(setup,/Tasks: guardianautostart/);
  assert.match(bridge,/JACO_INSTALLED/);
  assert.match(bridge,/JACO_DATA_DIR/);
  assert.match(bridge,/health-guardian\.mjs/);
  assert.doesNotMatch(bridge, /GATEWAY_TOKEN|STRIPE_|APPROVAL/);
});

test('Lite and full Windows product changes build from the same main commits', () => {
  const lite=fs.readFileSync(new URL('../../.github/workflows/lite-release.yml', import.meta.url),'utf8');
  const full=fs.readFileSync(new URL('../../.github/workflows/jaco-windows-release.yml', import.meta.url),'utf8');
  const filters = src => src.slice(src.indexOf('  push:')).match(/^    paths: \[([^\n]+)\]/m)?.[1];
  assert.ok(filters(lite));
  assert.equal(filters(lite),filters(full));
  const payload=fs.readFileSync(new URL('../../windows/product/Prepare-Release.ps1',import.meta.url),'utf8');
  assert.match(payload,/git -C \$root rev-parse HEAD/);
  assert.match(payload,/sourceCommit=\$sourceCommit/);
  assert.match(full,/\$identity\.sourceCommit -eq \$env:GITHUB_SHA/);
  assert.match(lite,/needs: \[verified-lite, pixel-arm64-smoke, windows-lite-smoke\]/);
});

test('installed state requires a per-user data root outside the package', () => {
  const packageDir = path.resolve('fixture-package');
  const data = path.resolve('fixture-operator-data');
  const env = { JACO_INSTALLED: '1', JACO_INSTALL_ROOT: packageDir, JACO_WORKSPACE_ROOT: packageDir };
  assert.equal(auraLegacyStateRoot({ ...env, JACO_DATA_DIR: data }, path.join(packageDir, 'runtime')), data);
  assert.throws(() => auraLegacyStateRoot(env, packageDir), /INSTALLED_DATA_ROOT_REQUIRED/);
  assert.throws(() => auraLegacyStateRoot({ ...env, JACO_DATA_DIR: path.join(packageDir, 'user-data') }, packageDir), /INSTALLED_DATA_ROOT_MUST_BE_OUTSIDE_PACKAGE/);
});
test('release runs the installed launcher as a non-admin from real Program Files', () => {
  const wf = fs.readFileSync(new URL('../../.github/workflows/jaco-windows-release.yml', import.meta.url), 'utf8');
  const probe = fs.readFileSync(new URL('../../windows/product/Test-InstalledReadOnly.ps1', import.meta.url), 'utf8');
  assert.match(wf, /Join-Path \$env:ProgramFiles 'JACO-CI-Payload'/);
  assert.match(wf, /Test-InstalledReadOnly\.ps1 -InstallDir \$protected -Installer \$exe/);
  assert.match(probe, /Start-Process .* -Credential \$credential -LoadUserProfile/);
  assert.match(probe, /WindowsBuiltInRole\]::Administrator/);
  assert.match(probe, /ProfileList.*\$ExpectedSid\) -Name ProfileImagePath/);
  assert.match(probe, /CI_STANDARD_USER_PROFILE_NOT_LOADED/);
  assert.match(probe, /JACO_STANDARD_USER_PROFILE_AND_LOCALAPPDATA_VERIFIED/);
  assert.match(wf, /Test-InstalledReadOnly\.ps1 -ProfileOnly\r?\n\s*- name: Install locked dependencies/);
  assert.match(probe, /GetFolderPath\(\$known, 'Create'\)/);
  assert.match(probe, /Initialize-CiShellFolder 'LocalApplicationData' 'Local AppData' 'AppData\\Local'/);
  assert.match(probe, /CI_STANDARD_USER_SHELL_FOLDER_REDIRECTED/);
  assert.match(probe, /CI_STANDARD_USER_LOCALAPPDATA_OUTSIDE_PROFILE/);
  assert.match(probe, /\$env:TMP = \$tempPath\r?\n\s*\$env:TEMP = \$tempPath/);
  assert.match(probe, /JACO_STANDARD_USER_TEMP_WRITE_READ_VERIFIED/);
  assert.match(probe, /JACO_SETUP_NO_LOG_CREATED/);
  assert.match(probe, /CI_BOOT_PACKAGE_WAS_WRITABLE/);
  assert.match(probe, /JACO_STANDARD_USER_INSTALL_REINSTALL_UNINSTALL_VERIFIED/);
  assert.match(probe, /Start-JACO\.ps1'\) -NoBrowser/);
  assert.match(probe, /CI_STANDARD_USER_RUNTIME_OWNER_MISMATCH/);
  assert.match(wf, /Test-InstalledReadOnly\.ps1 [^\r\n]+ -PerUserBoot/);
  assert.match(probe, /JACO_STANDARD_USER_INSTALLED_LOCALAPPDATA_BOOT_VERIFIED/);
  assert.match(probe, /CI_STANDARD_USER_WRONG_RUNTIME_EXECUTABLE/);
  assert.match(probe, /CI_STANDARD_USER_JOURNAL_NOT_IN_LOCALAPPDATA/);
});

test('Windows setup always uses current-user install, registry, and shortcuts', () => {
  const setup=fs.readFileSync(new URL('../../windows/product/JACO.iss',import.meta.url),'utf8');
  assert.match(setup, /^PrivilegesRequired=lowest$/m);
  assert.ok(setup.includes(String.raw`DefaultDirName={localappdata}\Programs\JACO CODE`));
  assert.match(setup, /PrepareToInstall/);
  assert.ok(setup.includes(String.raw`Root: HKCU; Subkey: "Software\JACO CODE"`));
  assert.doesNotMatch(setup, /PrivilegesRequiredOverridesAllowed|Root: HKLM|\{common(?:desktop|programs|startup)\}/);
});

test('installed launcher accepts optional DEGRADED only with all mandatory services and exact bundled identity', () => {
  const script=fs.readFileSync(new URL('../../windows/product/Start-JACO.ps1',import.meta.url),'utf8');
  assert.match(script, /\$startup\.state -ne 'DEGRADED'/);
  assert.match(script, /'workplace', 'runtime' \|/);
  assert.doesNotMatch(script, /'workplace', 'runtime', 'seer'/); // SEER degrades, never gates Desktop/Link
  assert.match(script, /\$startup\.ui\.state -ne 'HTTP_READY'/);
  assert.match(script, /\$process\.ExecutablePath -eq \$Node/);
  assert.match(script, /\$_\.OwningProcess -eq \[int\]\$receipt\.pid/);
  assert.match(script, /\$identity\.sourceCommit -eq \$expected\.sourceCommit/);
  assert.ok(script.includes(String.raw`runtime\release.json`));
  assert.doesNotMatch(script, /CURRENT_RELEASE/);
});

test('Windows, npm, Termux, Continuum and A2A advertise one product release version', () => {
  const read = relative => fs.readFileSync(new URL('../../' + relative, import.meta.url), 'utf8');
  const json = relative => JSON.parse(read(relative));
  const version = json('windows/product/version.json').version;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  for (const relative of ['package.json', 'runtime/package.json', 'runtime/CURRENT_RELEASE.json']) {
    assert.equal(json(relative).version, version, relative);
  }
  for (const relative of ['package-lock.json', 'runtime/package-lock.json']) {
    const lock = json(relative);
    assert.equal(lock.version, version, relative);
    assert.equal(lock.packages[''].version, version, relative + ' root package');
  }
  const releaseId = 'jaco-code-' + version;
  assert.equal(json('runtime/CURRENT_RELEASE.json').releaseId, releaseId);
  assert.ok(read('runtime/index.html').includes('"softwareVersion": "' + version + '"'));
  assert.ok(read('runtime/src/server/continuum/continuumRuntime.mjs').includes("releaseId:'" + releaseId + "',version:'" + version + "'"));
  assert.ok(read('runtime/src/server/continuum/standalone-server.mjs').includes("version:'" + version + "',releaseId:'" + releaseId + "'"));
  const router = read('runtime/server.ts').match(/app\.use\(createA2ARouter\(\{([\s\S]*?)\n  \}\)\);/);
  assert.ok(router?.[1].includes("version: '" + version + "'"), 'A2A AgentCard product version');
});

test('Windows upgrades refuse a locked bundled Node unless the operator authorizes quiescing', () => {
  const product = (file) => fs.readFileSync(new URL('../../windows/product/' + file, import.meta.url), 'utf8');
  const setup = product('JACO.iss');
  const guard = product('Upgrade-Preflight.cs');
  const proof = product('Test-InstalledReadOnly.ps1');
  assert.match(setup, /ExtractTemporaryFile\('JACO-Upgrade-Preflight.exe'\)/);
  assert.match(setup, /JACO_SETUP_IN_USE/);
  assert.match(setup, /JACOQUIESCE\|0/);
  assert.match(setup, /Excludes:[^\n]*node\.exe/, 'bundled Node excluded from force-replace payload');
  assert.doesNotMatch(setup, /node\.exe"; DestDir: "[^"]*tools[^"]*"; Flags: ignoreversion/, 'identical locked Node is never force-replaced');
  assert.match(setup, /InitializeUninstall/);
  assert.match(guard, /QueryFullProcessImageName/);
  assert.match(guard, /identity.User.Equals\(user\)/);
  assert.match(guard, /TerminateProcess\(SafeWaitHandle process/);
  assert.match(proof, /CI_SETUP_LOCK_EXPECTED_SAFE_REFUSAL/);
  assert.match(proof, /CI_SETUP_LOCK_WRONG_PROCESS_OR_DATA_LOST/);
});

test('Windows CI reports seconds for each installed first-start step', () => {
  const probe = fs.readFileSync(new URL('../../windows/product/Test-InstalledReadOnly.ps1', import.meta.url), 'utf8');
  assert.match(probe, /JACO_TIMING mode=\$mode step=/);
  assert.match(probe, /Add-CiTiming "setup-\$operation"/);
  assert.match(probe, /Add-CiTiming 'start-total'/);
});

test('Setup keeps JACO from starting until every file is in place', () => {
  const product = (file) => fs.readFileSync(new URL('../../windows/product/' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const setup = product('JACO.iss');
  const files = setup.slice(setup.indexOf('[Files]'), setup.indexOf('[Icons]')).split('\n').filter(line => line.startsWith('Source:'));
  assert.match(files.at(-1), /tools\\node\\node\.exe"; DestDir: "\{app\}\\tools\\node"/);
  assert.match(files[1], /Excludes: "[^"]*,\\tools\\node\\node\.exe"/);
  assert.match(setup, /WizardSilent, True\)/);
  assert.match(setup, /UninstallSilent, False\)/);
  const guard = product('Upgrade-Preflight.cs');
  const hold = guard.slice(guard.indexOf('static int Hold('), guard.indexOf('public static int Main('));
  assert.ok(hold.indexOf('File.Move(target, held)') < hold.indexOf('Running(images, user, stop)'), 'rename before stopping');
  assert.match(product('Start-JACO.ps1'), /run JACO Setup again/);
  assert.match(product('Test-InstalledReadOnly.ps1'), /CI_SETUP_HALFWAY_LEFT_RUNNABLE_MIX/);
});
