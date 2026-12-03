import type { Evidence } from "./types";

export interface Provider {
  id: string; revision: string; name: string; baseUrl: string; model: string; isDefault: boolean; status: string;
}

export async function analysisRequest(provider: Provider | null, evidence: Evidence[], paths: string[]) {
  if (!provider?.isDefault || !provider.id || !provider.revision || provider.status !== "connected") {
    throw new Error("请先在模型设置中测试并选择默认提供方，然后刷新证据。");
  }
  const selected = new Set(paths);
  const items = evidence.filter(item => selected.has(item.path));
  if (!selected.size || items.length !== selected.size || new Set(items.map(item => item.path)).size !== selected.size) {
    throw new Error("证据清单已变化，请刷新并重新勾选文件。");
  }
  const encoder = new TextEncoder();
  const pairs = await Promise.all(items.map(async item => {
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(item.text));
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    return [item.path, hex];
  }));
  return { paths: items.map(item => item.path), providerId: provider.id, providerRevision: provider.revision, evidenceHashes: Object.fromEntries(pairs) };
}
