import { strict as assert } from "node:assert";
import { Networks } from "@stellar/stellar-sdk";
import {
  intentHash,
  intentXdr,
  networkIdFromPassphrase,
  paymentMessage,
  policyExtra,
  recoveryExtra,
} from "./src/index.ts";

const token = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const vault = "CDVED5G5JRQXOOUEYLQIUQX3SFM4NY7YGKADMXZELAUJN7IDK4WI6VPU";
const to = "GAY5RGMJ7DYSEJ2LU6TIB3G7CRQJBPLH4QTS5VMGTI6SV6X3C6XJ3AZK";

const intent = intentHash({ token, from: vault, to, amount: 10_000_000n });
assert.equal(
  intent.toString("hex"),
  "75b0be6e53a55d810d2e67d23a78c661ae5ac55f80bce7746938687df38f79bc",
);
assert.equal(
  intentXdr({ token, from: vault, to, amount: 10_000_000n }).toString("hex"),
  "0000001000000001000000050000001200000001d7928b72c2703ccfeaf7eb9ff4ef4d504a55a8b979fc9b450ea2c842b4d1ce610000000f000000087472616e736665720000001200000001ea41f4dd4c61773a84c2e08a42fb9159c6e3f83280365f24582896fd03572c8f00000012000000000000000031d89989f8f122274ba7a680ecdf146090bd67e4272ed5869a3d2afafb17ae9d0000000a00000000000000000000000000989680",
);

const message = paymentMessage({
  networkId: networkIdFromPassphrase(Networks.TESTNET),
  vaultAddress: vault,
  laneId: 0,
  step: 0,
  signaturePayload: Buffer.alloc(32, 0x11),
  nextKeyHash: Buffer.alloc(32, 0x22),
  intentHash: intent,
});
assert.equal(
  message.toString("hex"),
  "b0e563450523bd1bdbe5970f15625a8608fa7062e5365140a866aa8a3f7c7b83",
);

assert.equal(
  recoveryExtra([Buffer.alloc(32, 0x11), Buffer.alloc(32, 0x22)]).toString("hex"),
  "35904f082b1e17b8ce2a15ec77f682d62db3767cf216393805d75599ceb17d45",
);
assert.equal(
  policyExtra({ recipients: [to, vault], maxPayment: 50_000_000n, dailyLimit: 200_000_000n }).toString("hex"),
  "050c00c55d7edd743a1ed5e8ea05185660ea067989e50e6ceb99a8c73bc37c8f",
);

console.log("encoding vectors match");
