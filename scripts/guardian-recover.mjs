#!/usr/bin/env node
/**
 * Two guardians propose recovery, wait out the short delay, execute.
 * Installs a new master seed for the live signer. Does not print seeds.
 */
import { guardianRecover } from "./demo-ops.mjs";

const result = await guardianRecover();
console.log(JSON.stringify(result, null, 2));
