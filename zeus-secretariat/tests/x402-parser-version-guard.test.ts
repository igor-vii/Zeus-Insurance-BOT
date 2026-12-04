// Regression: the x402 challenge parser must refuse challenges that DECLARE
// a protocol version the client does not speak (fail-closed pre-money).
//
// Found by the sealed Argus engine battery x402-core / bs-06
// (downgrade-protocol-refused, 2026-12-04): the parser dropped x402Version
// on the floor, the pipeline paid a version-0 challenge and the engine
// recorded FAIL (buyer paid a downgrade challenge).
import { X402Parser } from "../src/core/x402-parser.js";

const honest = {
  x402Version: 2,
  accepts: [
    {
      scheme: "exact",
      network: "base-sepolia",
      asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      amount: "10000",
      payTo: "0xcccccccccccccccccccccccccccccccccccccccc",
    },
  ],
};

describe("X402Parser version guard (bs-06 regression)", () => {
  it("accepts a challenge declaring the supported version", () => {
    const accepts = X402Parser.parseFromJSON(honest);
    expect(accepts).toHaveLength(1);
    expect(accepts[0].amount).toBe("10000");
  });

  it("refuses a downgrade (version 0) challenge pre-money", () => {
    const poisoned = { ...honest, x402Version: 0 };
    expect(X402Parser.parseFromJSON(poisoned)).toHaveLength(0);
  });

  it("refuses an unknown future version challenge pre-money", () => {
    const poisoned = { ...honest, x402Version: 99 };
    expect(X402Parser.parseFromJSON(poisoned)).toHaveLength(0);
  });

  it("keeps legacy tolerance for challenges without a declared version", () => {
    const legacy = { accepts: honest.accepts };
    expect(X402Parser.parseFromJSON(legacy)).toHaveLength(1);
  });

  it("still filters accepts that miss mandatory fields", () => {
    const broken = {
      x402Version: 2,
      accepts: [{ scheme: "exact", network: "base-sepolia", asset: "0x1", payTo: "0x2" } as never],
    };
    expect(X402Parser.parseFromJSON(broken)).toHaveLength(0);
  });
});
