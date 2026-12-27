#!/usr/bin/env node
/** Buy from examples/paid-api with the wallet in .secrets. */
import { Kleidi, xlm } from "../packages/sdk/src/index.ts";

const wallet = await Kleidi.load();
const res = await wallet.fetch("http://127.0.0.1:8790/data", { maxPrice: xlm("0.1") });
console.log("status", res.status);
console.log(await res.text());
if (res.status !== 200) process.exit(1);
