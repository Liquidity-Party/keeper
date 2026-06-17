import { readFileSync } from "node:fs";
import { getAddress, isAddress, type Address, type Hex } from "viem";

// The deployment registry shipped alongside the keeper. Resolved relative to this
// module so it works both compiled (dist/) and under tsx (src/).
const DEPLOYMENTS_URL = new URL("../deployment/liqp-deployments.json", import.meta.url);

interface DeploymentEntry {
  PartyConcierge?: string;
  PartyPlanner?: string;
}
type Deployments = Record<string, { v1?: DeploymentEntry }>;

export interface Config {
  rpcWsUrl: string;
  privateKey: Hex;
  chainId: number;
  conciergeAddress: Address;
  plannerAddress: Address;
  maxCount: bigint;
  noProgressRetries: number;
  retryDelayMs: number;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value.trim();
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Environment variable ${name} must be a positive number, got "${raw}"`);
  }
  return Math.floor(parsed);
}

function resolveDeployedAddress(chainId: number, key: keyof DeploymentEntry): Address | undefined {
  let deployments: Deployments;
  try {
    deployments = JSON.parse(readFileSync(DEPLOYMENTS_URL, "utf8")) as Deployments;
  } catch (err) {
    throw new Error(`Failed to read bundled deployments file at ${DEPLOYMENTS_URL.pathname}: ${String(err)}`);
  }
  const addr = deployments[String(chainId)]?.v1?.[key];
  return addr && isAddress(addr) ? getAddress(addr) : undefined;
}

function resolveAddress(envName: string, chainId: number, key: keyof DeploymentEntry): Address {
  const override = process.env[envName]?.trim();
  if (override) {
    if (!isAddress(override)) throw new Error(`${envName} is not a valid address: "${override}"`);
    return getAddress(override);
  }
  const fromDeployment = resolveDeployedAddress(chainId, key);
  if (!fromDeployment) {
    throw new Error(
      `No ${key} address for chainId ${chainId} in bundled deployments; set ${envName} explicitly.`,
    );
  }
  return fromDeployment;
}

export function loadConfig(): Config {
  const rpcWsUrl = required("RPC_WS_URL");
  if (!/^wss?:\/\//i.test(rpcWsUrl)) {
    throw new Error(`RPC_WS_URL must be a WebSocket URL (ws:// or wss://), got "${rpcWsUrl}"`);
  }

  const privateKeyRaw = required("PRIVATE_KEY");
  const privateKey = (privateKeyRaw.startsWith("0x") ? privateKeyRaw : `0x${privateKeyRaw}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error("PRIVATE_KEY must be a 32-byte hex string");
  }

  const chainId = intEnv("CHAIN_ID", 1);

  return {
    rpcWsUrl,
    privateKey,
    chainId,
    conciergeAddress: resolveAddress("CONCIERGE_ADDRESS", chainId, "PartyConcierge"),
    plannerAddress: resolveAddress("PLANNER_ADDRESS", chainId, "PartyPlanner"),
    maxCount: BigInt(intEnv("MAX_COUNT", 10)),
    noProgressRetries: intEnv("NO_PROGRESS_RETRIES", 3),
    retryDelayMs: intEnv("RETRY_DELAY_MS", 13000),
  };
}
