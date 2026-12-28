/**
 * Owner and guardian actions for the dashboard. Each one is read and checked first, and described
 * in plain words, so that a person can approve exactly what will run.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { StrKey } from "@stellar/stellar-sdk";

export type Now = { maxPayment: string; dailyLimit: string; recipients: string[]; lanes: number[]; pool: string | null };
export type Change = {
  title: string;
  /** What changes, as [name, value]. */
  lines: Array<[string, string]>;
  run(): Promise<unknown>;
};
type Tools = {
  now(): Promise<Now>;
  units(amount: string): bigint;
  show(units: bigint | string): string;
  /** Buy from a paid API. Not an owner action, but a website must ask before it can read other sites. */
  fetch(body: any): Promise<unknown>;
};

const MAX_RECIPIENTS = 50;

/** Which secret keys are on this computer. They may have been moved away, which is safer. */
export function keysHere(secrets: string) {
  const has = (name: string) => existsSync(join(secrets, name));
  return { owner: has("owner.seed"), guardians: has("guardian1.seed") && has("guardian2.seed") };
}

function amountOf(tools: Tools, value: unknown, name: string): bigint {
  if (typeof value !== "string") throw new Error(`${name} is missing`);
  const units = tools.units(value.trim());
  if (units <= 0n) throw new Error(`${name} must be more than zero`);
  return units;
}

export async function readChange(action: unknown, body: any, tools: Tools): Promise<Change> {
  const ops = () => import("./ops.mjs");
  switch (action) {
    case "policy": {
      const maxPayment = amountOf(tools, body.maxPayment, "the largest payment");
      const dailyLimit = amountOf(tools, body.dailyLimit, "the daily limit");
      if (maxPayment > dailyLimit) throw new Error("one payment cannot be larger than the daily limit");
      if (!Array.isArray(body.recipients)) throw new Error("the approved addresses are missing");
      const recipients = [...new Set<string>(body.recipients.map((item: unknown) => String(item).trim()))];
      if (!recipients.length) throw new Error("keep at least one approved address");
      if (recipients.length > MAX_RECIPIENTS) throw new Error(`a vault can have up to ${MAX_RECIPIENTS} approved addresses here`);
      for (const item of recipients) {
        if (!StrKey.isValidEd25519PublicKey(item) && !StrKey.isValidContract(item)) throw new Error(`"${item.slice(0, 60)}" is not a Stellar address`);
      }
      const now = await tools.now();
      const lines: Change["lines"] = [];
      if (BigInt(now.maxPayment) !== maxPayment) lines.push(["Most in one payment", `${tools.show(now.maxPayment)} to ${tools.show(maxPayment)}`]);
      if (BigInt(now.dailyLimit) !== dailyLimit) lines.push(["Most in 24 hours", `${tools.show(now.dailyLimit)} to ${tools.show(dailyLimit)}`]);
      for (const item of recipients) if (!now.recipients.includes(item)) lines.push(["Can now be paid", item]);
      for (const item of now.recipients) {
        if (!recipients.includes(item)) lines.push(["Can no longer be paid", item === now.pool ? `${item} (your private pool)` : item]);
      }
      if (!lines.length) throw new Error("nothing would change");
      return { title: "Change the rules", lines, run: async () => (await ops()).setPolicy({ maxPayment, dailyLimit, recipients }) };
    }
    case "freeze":
      return { title: "Freeze the wallet", lines: [["Payments", "All stop until the owner unfreezes the wallet"]], run: async () => (await ops()).ownerFreeze() };
    case "report":
      return {
        title: "Freeze with the payment key",
        lines: [["Payments", "All stop until the owner unfreezes the wallet"]],
        run: async () => (await ops()).conflictFreeze(),
      };
    case "unfreeze":
      return { title: "Unfreeze the wallet", lines: [["Payments", "Your agent can pay again, within your rules"]], run: async () => (await ops()).ownerUnfreeze() };
    case "lane": {
      const { lanes } = await tools.now();
      const laneId = [0, 1, 2, 3, 4, 5, 6, 7].find((id) => !lanes.includes(id));
      if (laneId === undefined) throw new Error("a vault can have eight lanes, and this one has them all");
      const budget = amountOf(tools, body.budget, "the lane's daily budget");
      return {
        title: `Add lane ${laneId}`,
        lines: [["Payments at the same time", `${lanes.length} to ${lanes.length + 1}`], ["The lane's daily budget", tools.show(budget)]],
        run: async () => (await ops()).addLane(laneId, budget),
      };
    }
    case "recover":
      return {
        title: "Replace every payment key",
        lines: [["Payment keys", "All replaced, signed by two guardians"], ["Payments", "Stopped until the recovery is finished"]],
        run: async () => (await ops()).guardianRecover(),
      };
    case "cancel-recovery":
      return { title: "Cancel the recovery", lines: [["Payment keys", "Stay as they are"]], run: async () => (await ops()).cancelRecovery() };
    case "fetch": {
      const url = new URL(String(body.url));
      if (!["http:", "https:"].includes(url.protocol)) throw new Error("the URL must start with http or https");
      const maxPrice = amountOf(tools, body.maxPrice, "the maximum price");
      return { title: "Buy from an API", lines: [["Address", url.href], ["Pays at most", tools.show(maxPrice)]], run: () => tools.fetch(body) };
    }
    default:
      throw new Error("unknown action");
  }
}
