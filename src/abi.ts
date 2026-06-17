// Minimal hand-written ABI fragments — only the functions/events the keeper uses.
// Canonical signatures live in ../../lmsr-amm/src/IPartyConcierge.sol and IPartyPlanner.sol.

export const conciergeAbi = [
  {
    type: "function",
    name: "executeMints",
    stateMutability: "nonpayable",
    inputs: [
      { name: "pool", type: "address" },
      { name: "maxCount", type: "uint256" },
    ],
    outputs: [{ name: "executed", type: "uint256" }],
  },
  {
    type: "function",
    name: "queueLength",
    stateMutability: "view",
    inputs: [{ name: "pool", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "event",
    name: "MintQueued",
    inputs: [
      { name: "requestId", type: "uint256", indexed: true },
      { name: "requester", type: "address", indexed: true },
      { name: "pool", type: "address", indexed: true },
      { name: "recipient", type: "address", indexed: false },
      { name: "isSwapMint", type: "bool", indexed: false },
      { name: "lpRemaining", type: "uint256", indexed: false },
      { name: "nativeEscrow", type: "uint256", indexed: false },
      { name: "deadline", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "MintRequestCanceled",
    inputs: [
      { name: "requestId", type: "uint256", indexed: true },
      { name: "canceler", type: "address", indexed: true },
      { name: "reason", type: "uint8", indexed: false },
    ],
  },
] as const;

export const plannerAbi = [
  {
    type: "function",
    name: "poolCount",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getAllPools",
    stateMutability: "view",
    inputs: [
      { name: "offset", type: "uint256" },
      { name: "limit", type: "uint256" },
    ],
    outputs: [{ name: "pools", type: "address[]" }],
  },
] as const;
