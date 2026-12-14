// Entry point bundled into the Lite download as dist/connect-clients.mjs and run by `jaco-lite connect`.
import { runConnectCli } from './clientConnect.mjs';
process.exitCode = runConnectCli(process.argv.slice(2), { entry: process.env.JACO_CONNECT_ENTRY });
