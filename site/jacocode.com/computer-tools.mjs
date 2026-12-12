// The computer itself, one named tool per thing to do, so an assistant works on it directly: terminal, programs that
// keep running, files and the browser. Each tool is one call to a server JACO runs on the computer; whether it may run
// is decided there, by what the user shared ("This computer": read or full access).
const S = (description, more = {}) => ({ type: 'string', minLength: 1, maxLength: 4000, ...(description ? { description } : {}), ...more });
const TEXT = 150_000;
const FILE = S('Full path, or relative to the project folder.');
const ID = S('Process id from start_process or list_processes.', { maxLength: 40 });
const WAIT = { type: 'number', minimum: 0, maximum: 30, description: 'Seconds to wait for new output, at most 30.' };
const FOLDER = S('Folder to run in. The project folder when left out.');
const URL_NOW = S('The address of the page you act on, exactly as read_page shows it.');
const PAGE = { url: URL_NOW, role: S('Role from read_page view "controls", such as button, link or textbox.', { maxLength: 60 }), name: S('The exact name from read_page view "controls".', { maxLength: 500 }) };
// The browser wants an id for every action, so that one is never carried out twice.
const act = (args = {}) => ({ ...args, actionId: 'assistant-' + crypto.randomUUID() });
const onPage = ({ url, ...args }) => act({ ...args, expectedUrl: url });
const KEYS = ['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', ' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'];
const VIEWS = { page: 'nova_observe', controls: 'nova_ax', html: 'nova_html' };

// name, title, server, its tool, changes something, description, properties, required, how the arguments are passed on
export const COMPUTER_TOOLS = [
  ['run_command', 'Run a command', 'shell', 'shell_run', true, 'Run a command in the terminal on the user’s computer (PowerShell on Windows, sh elsewhere) and get its output. Pipes and several commands work. For a program that keeps running, use start_process.', { command: S('', { maxLength: 30_000 }), folder: FOLDER, timeoutSeconds: { type: 'number', minimum: 1, maximum: 300, description: 'Default 120.' } }, ['command'], a => ({ command: a.command, cwd: a.folder, timeoutSeconds: a.timeoutSeconds })],
  ['start_process', 'Start a program', 'shell', 'process_start', true, 'Start a program that keeps running, such as a dev server or an interactive prompt (node -i, python -i). Answers with its id and first output.', { command: S('', { maxLength: 30_000 }), folder: FOLDER, waitSeconds: WAIT }, ['command'], a => ({ command: a.command, cwd: a.folder, waitSeconds: a.waitSeconds })],
  ['read_process_output', 'Read a program’s output', 'shell', 'process_read', false, 'New output of a started program since the last read, and whether it still runs.', { id: ID, waitSeconds: WAIT }, ['id']],
  ['write_process_input', 'Type into a program', 'shell', 'process_write', true, 'Type a line into a started program and read what it answers.', { id: ID, input: { type: 'string', maxLength: 30_000 }, waitSeconds: WAIT }, ['id', 'input']],
  ['stop_process', 'Stop a program', 'shell', 'process_stop', true, 'Stop a program started with start_process, and everything it started.', { id: ID }, ['id']],
  ['list_processes', 'Started programs', 'shell', 'process_list', false, 'Programs started with start_process, running and recently ended.', {}, []],
  ['read_file', 'Read a file', 'filesystem', 'read_text_file', false, 'Read a text file on the user’s computer. "head" or "tail" limits it to that many lines.', { path: FILE, head: { type: 'number', minimum: 1, maximum: 100_000 }, tail: { type: 'number', minimum: 1, maximum: 100_000 } }, ['path']],
  ['write_file', 'Write a file', 'filesystem', 'write_file', true, 'Create a text file or replace its whole content. To change a part, use edit_file.', { path: FILE, content: { type: 'string', maxLength: TEXT } }, ['path', 'content']],
  ['edit_file', 'Edit a file', 'filesystem', 'edit_file', true, 'Replace one exact piece of text in a file. It must occur exactly once.', { path: FILE, oldText: { type: 'string', minLength: 1, maxLength: TEXT }, newText: { type: 'string', maxLength: TEXT } }, ['path', 'oldText', 'newText'], a => ({ path: a.path, edits: [{ oldText: a.oldText, newText: a.newText }] })],
  ['list_directory', 'List a folder', 'filesystem', 'list_directory', false, 'List the files and folders in a folder.', { path: FILE }, ['path']],
  ['search_files', 'Find files', 'filesystem', 'search_files', false, 'Find files and folders by name below a folder. * is a wildcard. To search inside files, use run_command.', { path: FILE, pattern: S('', { maxLength: 300 }) }, ['path', 'pattern']],
  ['move_file', 'Move or rename', 'filesystem', 'move_file', true, 'Move or rename a file or folder.', { source: FILE, destination: FILE }, ['source', 'destination']],
  ['create_directory', 'Create a folder', 'filesystem', 'create_directory', true, 'Create a folder, with its parents.', { path: FILE }, ['path']],
  ['open_page', 'Open a web page', 'browser', 'nova_navigate', true, 'Open an address in JACO’s browser on the user’s computer.', { url: S('', { pattern: '^https?://' }) }, ['url'], act],
  ['read_page', 'Read the web page', 'browser', null, false, 'Read the page the browser shows: "page" (address and text), "controls" (what can be clicked or typed into) or "html".', { view: { type: 'string', enum: Object.keys(VIEWS) } }, [], () => ({})],
  ['screenshot', 'Picture of the web page', 'browser', 'nova_screenshot', false, 'A picture of the page the browser shows.', {}, []],
  ['click', 'Click on the web page', 'browser', 'nova_click_named', true, 'Click one control on the page. Purchases are refused.', PAGE, ['url', 'role', 'name'], onPage],
  ['type_text', 'Type on the web page', 'browser', 'nova_type_named', true, 'Type into one field on the page.', { ...PAGE, text: { type: 'string', maxLength: 20_000 } }, ['url', 'role', 'name', 'text'], onPage],
  ['press_key', 'Press a key on the web page', 'browser', 'nova_press', true, 'Press one key where the cursor is on the page.', { url: URL_NOW, key: { type: 'string', enum: KEYS } }, ['url', 'key'], onPage],
].map(([name, title, connection, target, changes, description, properties, required, pass = a => a]) => ({
  name, title, description, properties, required, changes,
  /** The call to the computer. Arguments left out are not sent. */
  request: args => ({ connection, tool: target || VIEWS[args.view || 'page'], arguments: Object.fromEntries(Object.entries(pass(args)).filter(([, value]) => value !== undefined)) }),
}));
