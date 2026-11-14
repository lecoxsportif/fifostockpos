// Start, stop and reset the local PowerSync Service (#22). Node built-ins and the docker CLI only.
//   node scripts/powersync.mjs start | stop | reset
// `start` needs `supabase start` to be running (and `supabase db reset` to have been run).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const ROOT = new URL("..", import.meta.url);
const COMPOSE = new URL("powersync/docker-compose.yml", ROOT);
const composeFile = decodeURIComponent(
  COMPOSE.pathname.replace(/^\/([A-Za-z]:)/, "$1"),
);
const DB_CONTAINER = "supabase_db_fifostockpos";
const URL_READY = "http://127.0.0.1:8080";

function fail(step, message) {
  console.error(`powersync: FAILED at step "${step}": ${message}`);
  process.exit(1);
}

function docker(args, input) {
  const run = spawnSync("docker", args, { encoding: "utf8", input });
  if (run.error) return { ok: false, out: String(run.error.message) };
  return {
    ok: run.status === 0,
    out: `${run.stdout ?? ""}${run.stderr ?? ""}`.trim(),
  };
}

const compose = (...args) => docker(["compose", "-f", composeFile, ...args]);

async function start() {
  const step1 = "check the Supabase database container";
  const running = docker(["inspect", "-f", "{{.State.Running}}", DB_CONTAINER]);
  if (!running.ok || running.out !== "true")
    fail(
      step1,
      `container ${DB_CONTAINER} is not running. Run: supabase start`,
    );
  console.log(`1/5 ${DB_CONTAINER} is running`);

  const step2 = "check wal_level";
  const wal = docker([
    "exec",
    DB_CONTAINER,
    "psql",
    "-U",
    "postgres",
    "-tAc",
    "show wal_level",
  ]);
  if (!wal.ok) fail(step2, wal.out);
  if (wal.out !== "logical")
    fail(step2, `wal_level is "${wal.out}", PowerSync needs "logical"`);
  console.log("2/5 wal_level is logical");

  const step3 = "apply powersync/setup.sql";
  const setup = docker(
    [
      "exec",
      "-i",
      DB_CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    readFileSync(new URL("powersync/setup.sql", ROOT), "utf8"),
  );
  if (!setup.ok) fail(step3, setup.out);
  console.log("3/5 replication role is set up");

  const step4 = "docker compose up";
  const up = compose("up", "-d");
  if (!up.ok) fail(step4, up.out);
  console.log("4/5 containers are up");

  const step5 = "wait for the service";
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${URL_READY}/probes/readiness`);
      if (res.ok) {
        console.log(`5/5 PowerSync answers on ${URL_READY}`);
        return;
      }
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  fail(
    step5,
    `no answer from ${URL_READY} within 60 seconds. See: docker logs fifostockpos_powersync`,
  );
}

function stop(removeData) {
  const step = removeData ? "docker compose down -v" : "docker compose down";
  const down = compose("down", ...(removeData ? ["-v"] : []));
  if (!down.ok) fail(step, down.out);
  console.log(
    removeData
      ? "PowerSync stopped, storage volume deleted"
      : "PowerSync stopped, storage volume kept",
  );
}

const command = process.argv[2];
if (command === "start") await start();
else if (command === "stop") stop(false);
else if (command === "reset") stop(true);
else {
  console.error("usage: node scripts/powersync.mjs start | stop | reset");
  process.exit(2);
}
