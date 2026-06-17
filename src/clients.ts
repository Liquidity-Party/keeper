import {
  createPublicClient,
  createWalletClient,
  defineChain,
  webSocket,
  type Chain,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Config } from "./config.js";

export interface Clients {
  chain: Chain;
  publicClient: PublicClient;
  walletClient: WalletClient;
  account: ReturnType<typeof privateKeyToAccount>;
}

export function createClients(config: Config): Clients {
  const chain = defineChain({
    id: config.chainId,
    name: `chain-${config.chainId}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [], webSocket: [config.rpcWsUrl] } },
  });

  // Single WS transport: auto-reconnect on drop, keepAlive ping to detect dead sockets.
  const transport = webSocket(config.rpcWsUrl, {
    keepAlive: true,
    reconnect: true,
  });

  const account = privateKeyToAccount(config.privateKey);

  const publicClient = createPublicClient({ chain, transport });
  const walletClient = createWalletClient({ chain, transport, account });

  return { chain, publicClient, walletClient, account };
}
