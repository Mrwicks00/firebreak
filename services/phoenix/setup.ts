// One-shot fork setup (fork only): deploy the guard, freeze the clock, fund + register + activate the
// owner's Phoenix trader. Idempotent enough to re-run. Needs the fork up (scripts/fork-start.sh).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GUARD_PROGRAM_ID, call, rpc } from "./fork.ts";
import { address } from "@solana/kit";

const so = readFileSync(fileURLToPath(new URL("../../target/deploy/guard.so", import.meta.url)));
await call("surfnet_writeProgram", [GUARD_PROGRAM_ID, so.toString("hex"), 0]);
const acc = await rpc.getAccountInfo(address(GUARD_PROGRAM_ID), { encoding: "base64" }).send();
console.log("guard deployed on fork, executable =", acc.value?.executable);
process.exit(0);
