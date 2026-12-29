/** قراءة سبب قيد الرصيد الذي خزّنه المحرك، لا تحليل نص من الزبون ولا تخمين تكلفة. */
export interface BalanceFailure {
  code: string;
  requiredUsd: number | null;
  balanceUsd: number | null;
  shortUsd: number | null;
  share: number;
}
export function balanceGap(required: number, balance: number): number {
  return Math.max(0, Math.ceil((required - balance - 1e-9) * 100) / 100);
}
export function parseBalanceFailure(error: string | null | undefined): BalanceFailure | null {
  const m = /^(?:all_providers_failed: )?balance_(guard|short): ([a-z0-9_-]+) (.*)$/i.exec(error ?? '');
  if (!m) return null;
  let requiredUsd: number | null = null, balanceUsd: number | null = null, share = 1;
  if (m[1] === 'guard') {
    const g = /^need ([\d.]+) is above ([\d.]+)% of the (?:stored )?balance ([\d.]+)(?: USD)?$/.exec(m[3]);
    if (g && Number(g[2]) > 0 && Number(g[2]) <= 100) {
      share = Number(g[2]) / 100;
      requiredUsd = Number(g[1]) / share;
      balanceUsd = Number(g[3]);
    }
  } else {
    const g = /^balance ([\d.]+) USD does not cover ([\d.]+) USD$/i.exec(m[3]);
    if (g) { balanceUsd = Number(g[1]); requiredUsd = Number(g[2]); }
  }
  if (requiredUsd !== null && !Number.isFinite(requiredUsd)) requiredUsd = null;
  if (balanceUsd !== null && !Number.isFinite(balanceUsd)) balanceUsd = null;
  return { code: m[2].toLowerCase(), requiredUsd, balanceUsd,
    shortUsd: requiredUsd !== null && balanceUsd !== null ? balanceGap(requiredUsd, balanceUsd) : null, share };
}
