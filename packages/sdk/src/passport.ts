/** Passports are optional, because their proof libraries are large and licensed under GPL-3.0. */
export type PassportProof = {
  proof: unknown;
  publicSignals: string[];
  policy: string;
  provider: string;
  requestId: string;
  now: number;
};

export async function provePassport(opts: {
  agentId: string;
  policy: string;
  provider: string;
  requestId: string;
}): Promise<PassportProof> {
  const passport = await import("@kleidi/passport").catch((err) => {
    if (err?.code !== "ERR_MODULE_NOT_FOUND" || !String(err.message).includes("'@kleidi/passport'")) throw err;
    throw new Error("passports are an optional add-on. Run `npm install @kleidi/passport`");
  });
  return passport.provePassport(opts);
}
