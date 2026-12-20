#!/usr/bin/env node
// Restart-loop wrapper for long-lived workers under scripts/local.mjs.
//
// Workers exit with code 75 when their source files change under them
// (see lib/workers/code-freshness.ts), so a worker started days ago can
// never keep serving stale code unnoticed. This wrapper restarts the
// child only on that code-change exit; any other exit (crash, clean
// shutdown) propagates unchanged, matching the previous no-restart
// behavior. launchd-supervised workers don't need this wrapper —
// KeepAlive already respawns them on any exit.
//
// Usage: node scripts/worker-supervise.mjs -- <command> [args...]
import { spawn } from "node:child_process";

const CODE_CHANGE_EXIT_CODE = 75;

const separator = process.argv.indexOf("--");
const command = separator >= 0 ? process.argv[separator + 1] : undefined;
const args = separator >= 0 ? process.argv.slice(separator + 2) : [];
if (!command) {
  console.error("[worker-supervise] usage: worker-supervise.mjs -- <command> [args...]");
  process.exit(2);
}

let child = null;
let stopping = false;

function forward(signal) {
  stopping = true;
  try {
    child?.kill(signal);
  } catch {
    // Child already exited.
  }
}
process.once("SIGINT", () => forward("SIGINT"));
process.once("SIGTERM", () => forward("SIGTERM"));

function run() {
  child = spawn(command, args, { stdio: "inherit", env: process.env });
  child.on("error", (error) => {
    console.error(`[worker-supervise] failed to start ${command}: ${error.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    child = null;
    if (stopping) {
      process.exit(code ?? (signal ? 1 : 0));
      return;
    }
    if (code === CODE_CHANGE_EXIT_CODE) {
      console.error("[worker-supervise] worker exited for code change; restarting on current code");
      run();
      return;
    }
    process.exit(code ?? (signal ? 1 : 0));
  });
}

run();
