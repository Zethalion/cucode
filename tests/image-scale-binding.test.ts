import { describe, expect, test } from "bun:test";

// The PowerShell scale-binding regression (src/image.ts buildScript).
// [Math]::Min resolves by the FIRST argument's type: when the first quotient
// lands exactly on an int (maxW / srcW with srcW dividing maxW - crops and
// small images hit this constantly), the binder picks Min(Int32,Int32) and
// truncates the second double. A 0.008 scale becomes 0, Max(1, round(w*0))
// becomes 1, and every thumbnail collapses to 1x1 pixels. The script now
// casts both dividends to [double]; these tests pin both the trap (so the
// cast is never "simplified" away) and the fixed expression.

const havePwsh = Bun.spawnSync(["pwsh", "-NoProfile", "-Command", "'ok'"]).exitCode === 0;

// Comma-decimal cultures print 0.008 as "0,008"; normalize before parsing.
const pwshNumber = (expr: string): number => {
  const run = Bun.spawnSync(["pwsh", "-NoProfile", "-Command", expr]);
  return Number(run.stdout.toString().trim().replace(",", "."));
};

describe("PowerShell Min scale binding (image decode)", () => {
  test("the trap: an exact first quotient truncates the second double to 0", () => {
    if (!havePwsh) return;
    expect(pwshNumber("[Math]::Min(52 / 52, 24 / 3000)")).toBe(0);
  });

  test("the fix: both dividends cast to double keep the true scale", () => {
    if (!havePwsh) return;
    expect(pwshNumber("[Math]::Min([double]52 / 52, [double]24 / 3000)")).toBeCloseTo(0.008, 5);
  });

  test("the fix holds when the second quotient is the exact one too", () => {
    if (!havePwsh) return;
    expect(pwshNumber("[Math]::Min([double]52 / 4000, [double]24 / 24)")).toBeCloseTo(0.013, 5);
  });
});
