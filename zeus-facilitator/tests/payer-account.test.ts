/**
 * P4 (ecosystem research 2026-11-10): honest payer-account enforcement.
 *
 * Settlement goes through FiatToken transferWithAuthorization — on-chain
 * ECDSA recovery ONLY. An ERC-1271 / Safe contract wallet could never be
 * settled on-chain, so verification must reject it with a PRECISE verdict
 * (payer_contract_wallet_unsupported) instead of a generic invalid_signature,
 * and /supported must disclose the constraint (payerAccountTypes).
 *
 * EIP-7702 delegated EOAs remain fine: they still sign with their own EOA
 * key, so ECDSA recovery succeeds and the getCode probe never fires.
 */
import { ZeusFacilitator } from "../src/server.js";
import { verifyOffChain, verifyRequest } from "../src/verify.js";
import { toFunctionSelector } from "viem";
import { NETWORK, TEST_GAS_KEY, TEST_OTHER_KEY, buildSignedRequest, fakeRpc } from "./helpers.js";
import { privateKeyToAccount } from "viem/accounts";
import type { Server } from "node:http";

const CONTRACT_CODE = "0x6080604052" + "42".repeat(16); // non-empty bytecode

/** Passes the balance check (balanceOf -> 1e6) with a configurable getCode. */
function fundedRpcWithCode(code: string) {
  return fakeRpc({
    async getCode() {
      return code;
    },
    async call(_to: string, data: string) {
      if (data.startsWith(toFunctionSelector("balanceOf(address)"))) {
        return "0x" + "00".repeat(30) + "0f4240"; // 1_000_000 atomic units
      }
      return "0x" + "00".repeat(64);
    },
  });
}

async function boot(rpc = fundedRpcWithCode("0x")): Promise<{ url: string; server: Server }> {
  const config = {
    network: NETWORK,
    rpcUrls: ["http://127.0.0.1:1"],
    gasPrivateKey: TEST_GAS_KEY,
    apiKey: "",
    port: 0,
    nodeEnv: "test",
    receiptTimeoutMs: 5000,
    checkPayerBalance: true,
  };
  const facilitator = new ZeusFacilitator({ config, rpc, account: privateKeyToAccount(TEST_GAS_KEY) });
  const server = facilitator.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, server };
}

describe("P4: payer-account enforcement", () => {
  it("verifyOffChain flags a recovery mismatch as a suspected contract wallet", async () => {
    const { request } = await buildSignedRequest({ signWith: TEST_OTHER_KEY });
    const outcome = await verifyOffChain(request, NETWORK, Date.now());
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.reason).toBe("invalid_signature");
      expect(outcome.suspectedContractWallet).toBeDefined();
      expect(outcome.suspectedContractWallet!.from.toLowerCase()).toBe(
        request.paymentPayload.payload.authorization.from.toLowerCase(),
      );
    }
  });

  it("verifyRequest: CONTRACT wallet payer → precise payer_contract_wallet_unsupported", async () => {
    const { request } = await buildSignedRequest({ signWith: TEST_OTHER_KEY });
    const outcome = await verifyRequest(request, NETWORK, fundedRpcWithCode(CONTRACT_CODE), {
      checkPayerBalance: true,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.reason).toBe("payer_contract_wallet_unsupported");
      expect(outcome.detail).toContain("transferWithAuthorization");
      expect(outcome.detail).toContain("ECDSA");
    }
  });

  it("verifyRequest: wrong key on an EOA (empty code) stays invalid_signature — probe refines, never widens", async () => {
    const { request } = await buildSignedRequest({ signWith: TEST_OTHER_KEY });
    const outcome = await verifyRequest(request, NETWORK, fundedRpcWithCode("0x"), {
      checkPayerBalance: true,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      // The suspicion is set (any mismatch MIGHT be a contract wallet), but
      // with empty on-chain code the verdict stays the cryptographic one.
      expect(outcome.reason).toBe("invalid_signature");
    }
  });

  it("verifyRequest: correct EOA signer is unaffected (7702-delegated EOAs sign with their key)", async () => {
    const { request, payer } = await buildSignedRequest();
    const outcome = await verifyRequest(request, NETWORK, fundedRpcWithCode(CONTRACT_CODE), {
      checkPayerBalance: true,
    });
    // NOTE: getCode is only probed on a recovery MISMATCH — a correct EOA
    // signature never triggers the probe, even if the address carries code
    // (EIP-7702 delegation is exactly this case).
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.payer.toLowerCase()).toBe(payer.toLowerCase());
  });

  it("HTTP /verify surfaces the precise verdict in invalidReason", async () => {
    const { url, server } = await boot(fundedRpcWithCode(CONTRACT_CODE));
    try {
      const { request } = await buildSignedRequest({ signWith: TEST_OTHER_KEY });
      const res = await fetch(`${url}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      const body = (await res.json()) as { isValid: boolean; invalidReason?: string };
      expect(res.status).toBe(200);
      expect(body.isValid).toBe(false);
      expect(body.invalidReason ?? "").toContain("payer_contract_wallet_unsupported");
    } finally {
      server.close();
    }
  });

  it("GET /supported discloses payerAccountTypes (honest capability surface)", async () => {
    const { url, server } = await boot();
    try {
      const res = await fetch(`${url}/supported`);
      const body = (await res.json()) as {
        kinds: Array<Record<string, unknown>>;
        payerAccountTypes?: string[];
      };
      expect(res.status).toBe(200);
      expect(Array.isArray(body.kinds)).toBe(true);
      expect(body.kinds[0]).toMatchObject({ x402Version: 2, scheme: "exact", network: "eip155:196" });
      expect(body.payerAccountTypes).toEqual(["eoa", "eoa-eip7702-delegated"]);
    } finally {
      server.close();
    }
  });
});
