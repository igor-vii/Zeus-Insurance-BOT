const isInt = (s) => /^\d+$/.test(s);
const hasDot = (s) => s.includes(".");
export function comparePriceStrings(left, right) {
    const l = String(left).trim();
    const r = String(right).trim();
    if (isInt(l) && isInt(r)) {
        return BigInt(l) === BigInt(r) ? "equal" : "differ";
    }
    if (hasDot(l) && hasDot(r)) {
        const scale = Math.max(l.split(".")[1].length, r.split(".")[1].length);
        const scaled = (s) => {
            const [intPart, fracPart = ""] = s.split(".");
            return BigInt(intPart + fracPart.padEnd(scale, "0"));
        };
        return scaled(l) === scaled(r) ? "equal" : "differ";
    }
    // Mixed units: without asset decimals the conversion is unknowable —
    // comparing them is a unit error, not arithmetic. Fail closed.
    return "incomparable";
}
export function evaluatePriceBinding(input) {
    const { policy, requirement, ledgerEntry, ledgerSupported } = input;
    const reqAmount = String(requirement.amount).trim();
    // Defense 1: expectedPrice — exact binding.
    if (policy.expectedPrice !== undefined) {
        const comparison = comparePriceStrings(requirement.amount, policy.expectedPrice);
        if (comparison !== "equal") {
            return {
                allowed: false,
                evidence: {
                    reason: comparison === "incomparable"
                        ? "INCOMPARABLE_UNITS: expectedPrice and requirement.amount use different unit conventions"
                        : "PRICE_DRIFT: requirement.amount != policy.expectedPrice (maxPrice is only a ceiling — bind the price explicitly)",
                    required: reqAmount,
                    expected: policy.expectedPrice,
                },
            };
        }
        return { allowed: true, boundAmount: reqAmount, boundBy: "expectedPrice" };
    }
    // Defense 2: quote ledger — cross-operation drift detection.
    if (ledgerEntry) {
        const comparison = comparePriceStrings(ledgerEntry.amount, reqAmount);
        if (comparison !== "equal") {
            return {
                allowed: false,
                evidence: {
                    reason: comparison === "incomparable"
                        ? "QUOTE_DRIFT_DETECTED (INCOMPARABLE_UNITS): seller quotes a different unit convention than the previous operation for the same route"
                        : "QUOTE_DRIFT_DETECTED: seller quotes a different amount than the previous operation for the same route",
                    quoteKey: ledgerEntry.quoteKey,
                    previousAmount: ledgerEntry.amount,
                    previousSeenAt: ledgerEntry.seenAt,
                    currentAmount: reqAmount,
                },
            };
        }
        return { allowed: true, boundAmount: reqAmount, boundBy: "quoteLedger" };
    }
    // No binding available: maxPrice (checked by the caller) is only a ceiling.
    // This is the LEGACY behavior — allowed, but honestly labeled so evidence
    // distinguishes bound prices from ceiling-only prices.
    void ledgerSupported;
    return { allowed: true, boundAmount: reqAmount, boundBy: "maxPriceOnly" };
}
//# sourceMappingURL=price-binding.js.map