/**
 * D2 pre-deploy live probe — READ-ONLY, spends nothing, no keys needed.
 *
 * Answers, against the REAL X Layer network (not a fork):
 *   1. RPC reachable WITH the mandatory UA header (OKX empty-200 trap for
 *      non-browser User-Agents — see DEPLOY.md).
 *   2. chainId == 196, block advancing, current gas price (economics refresh).
 *   3. USDC identity: name/symbol/decimals/version.
 *   4. EIP-712 DOMAIN_SEPARATOR on-chain == recomputed from the PINNED domain
 *      ("USD Coin"/"2") — re-derived, not just compared to a stored constant.
 *   5. EIP-3009 rail present in the IMPLEMENTATION bytecode (USDC sits behind
 *      a proxy): transferWithAuthorization, receiveWithAuthorization,
 *      authorizationState(address,bytes32).
 *   6. thirdweb fallback RPC (196.rpc.thirdweb.com) answers without a key.
 *
 * Usage: node scripts/xlayer-live-probe.mjs [output.json]
 * Exit: 0 iff all checks pass.
 */
import {
  createPublicClient,
  http,
  defineChain,
  getFunctionSelector,
  keccak256,
  toBytes,
  encodeAbiParameters,
} from "viem";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const RPC = process.env.XLAYER_RPC ?? "https://xlayerrpc.okx.com";
const FALLBACK_RPC = "https://196.rpc.thirdweb.com";
const USDC = "0x74b7F16337b8972027F6196A17a631aC6dE26d22";
const PINNED_DOMAIN = Object.freeze({ name: "USD Coin", version: "2" });
const UA = { "User-Agent": "Mozilla/5.0 (compatible; zeus-facilitator/1.0)" };

const xlayer = defineChain({
  id: 196,
  name: "X Layer",
  nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
  blockExplorers: {
    default: { name: "OKLink", url: "https://www.oklink.com/x-layer" },
  },
});

const client = createPublicClient({
  chain: xlayer,
  transport: http(RPC, { fetchOptions: { headers: UA }, timeout: 20_000 }),
});

const tokenAbi = [
  { name: "name", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { name: "symbol", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { name: "decimals", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { name: "version", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { name: "DOMAIN_SEPARATOR", type: "function", stateMutability: "view", inputs: [], outputs: [{ type: "bytes32" }] },
];

const selectors = {
  transferWithAuthorization: getFunctionSelector(
    "transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)",
  ),
  receiveWithAuthorization: getFunctionSelector(
    "receiveWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)",
  ),
  authorizationState: getFunctionSelector("authorizationState(address,bytes32)"),
};

const result = {
  probedAt: new Date().toISOString(),
  rpc: RPC,
  usdc: USDC,
  pinnedDomain: PINNED_DOMAIN,
};
const checks = [];
const ok = (name, pass, detail) => checks.push({ name, pass, detail });
const failMsg = (e) => String(e?.shortMessage ?? e?.message ?? e);

// --- 1/2. RPC + chain + gas ------------------------------------------------
let gasPriceWei;
try {
  result.chainId = await client.getChainId();
  const [blockNumber, block] = await Promise.all([
    client.getBlockNumber(),
    client.getBlock(),
  ]);
  gasPriceWei = await client.getGasPrice();
  result.blockNumber = Number(blockNumber);
  result.blockTimestamp = Number(block.timestamp);
  result.gasPriceGwei = Number(gasPriceWei) / 1e9;
  ok("rpc_reachable_with_ua", true, `block=${result.blockNumber}`);
  ok("chain_is_196", result.chainId === 196, `chainId=${result.chainId}`);
} catch (e) {
  ok("rpc_reachable_with_ua", false, failMsg(e));
}

// --- 3/4. USDC identity + domain re-derivation ------------------------------
try {
  const [name, symbol, decimals, version, onChainDomainSeparator] =
    await Promise.all([
      client.readContract({ address: USDC, abi: tokenAbi, functionName: "name" }),
      client.readContract({ address: USDC, abi: tokenAbi, functionName: "symbol" }),
      client.readContract({ address: USDC, abi: tokenAbi, functionName: "decimals" }),
      client.readContract({ address: USDC, abi: tokenAbi, functionName: "version" }),
      client.readContract({ address: USDC, abi: tokenAbi, functionName: "DOMAIN_SEPARATOR" }),
    ]);
  result.usdcIdentity = { name, symbol, decimals, version };
  result.onChainDomainSeparator = onChainDomainSeparator;

  // FiatToken DOMAIN_SEPARATOR = keccak256(abi.encode(typeHash,
  //   keccak256(name), keccak256(version), chainId, verifyingContract)) —
  // the strings are hashed INSIDE the encode, not passed as dynamic types.
  const typeHash = keccak256(
    toBytes("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
  );
  const computed = keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
      [
        typeHash,
        keccak256(toBytes(PINNED_DOMAIN.name)),
        keccak256(toBytes(PINNED_DOMAIN.version)),
        196n,
        USDC,
      ],
    ),
  );
  result.computedDomainSeparator = computed;

  ok(
    "domain_matches_pinned",
    onChainDomainSeparator.toLowerCase() === computed.toLowerCase(),
    `on-chain=${onChainDomainSeparator} computed=${computed}`,
  );
} catch (e) {
  ok("domain_matches_pinned", false, failMsg(e));
}

// --- 5. EIP-3009 rail: USDC sits behind a proxy; check the IMPLEMENTATION ---
const PROXY_SLOTS = [
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc", // EIP-1967
  "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed74f9b", // legacy zos AdminUpgradeabilityProxy
];
const DOCUMENTED_IMPLEMENTATION = "0x19556fd56bf1298090d491f995a743ed71bdf89b"; // DEPLOY.md, verified 2026-10-26
try {
  const proxyCode = await client.getBytecode({ address: USDC });
  const proxySize = proxyCode ? (proxyCode.length - 2) / 2 : 0;
  ok("usdc_code_present", proxySize > 0, `proxy runtime ${proxySize} bytes`);

  let implementation;
  for (const slot of PROXY_SLOTS) {
    const v = await client.getStorageAt({ address: USDC, slot });
    const candidate = "0x" + v.slice(-40).toLowerCase();
    if (candidate === `0x${"0".repeat(40)}`) continue;
    const code = await client.getBytecode({ address: candidate });
    if (code && code.length > 2) {
      implementation = candidate;
      break;
    }
  }
  if (!implementation) implementation = DOCUMENTED_IMPLEMENTATION;
  result.implementation = implementation;

  const implCode = await client.getBytecode({ address: implementation });
  const implSize = implCode ? (implCode.length - 2) / 2 : 0;
  result.implementationCodeSizeBytes = implSize;
  ok("implementation_code_present", implSize > 0, `${implSize} bytes at ${implementation}`);
  for (const [label, sel] of Object.entries(selectors)) {
    ok(`eip3009_${label}`, Boolean(implCode) && implCode.toLowerCase().includes(sel.slice(2).toLowerCase()), sel);
  }
} catch (e) {
  ok("eip3009_selectors", false, failMsg(e));
}

// --- OKB price (metadata only, never a hard check) --------------------------
try {
  const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=okb&vs_currencies=usd");
  if (r.ok) {
    const j = await r.json();
    if (typeof j?.okb?.usd === "number") result.okbUsd = j.okb.usd;
  }
} catch {
  /* price metadata is optional */
}
if (result.gasPriceGwei !== undefined && result.okbUsd) {
  const worstCaseWei = BigInt(120_000) * gasPriceWei;
  result.settleCostUsdWorstCase =
    (Number(worstCaseWei) / 1e18) * result.okbUsd;
  result.oneOkbCoversSettlements = Math.floor(1e18 / Number(worstCaseWei));
}

// --- 6. thirdweb fallback RPC ------------------------------------------------
try {
  const r = await fetch(FALLBACK_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
  });
  const j = await r.json();
  ok("thirdweb_fallback_no_key", j?.result === "0xc4", `http=${r.status} chainId=${j?.result}`);
} catch (e) {
  ok("thirdweb_fallback_no_key", false, failMsg(e));
}

result.checks = checks;
result.allPass = checks.every((c) => c.pass);

console.log(JSON.stringify(result, null, 2));
if (process.argv[2]) {
  mkdirSync(dirname(process.argv[2]), { recursive: true });
  writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + "\n");
  console.error(`evidence written: ${process.argv[2]}`);
}
process.exit(result.allPass ? 0 : 1);
