// WebSocket compatibility shim — MUST be imported before viem.
//
// Node 21+ ships a built-in (undici) `globalThis.WebSocket`. Our RPC provider
// (chainnodes.org, fronted by fly.io) rejects upgrade requests from that
// implementation: the handshake never completes and every call fails with
// "Received network error or non-101 status code". The classic `ws` library
// performs an HTTP/1.1 upgrade the edge accepts, and works fine.
//
// viem resolves its WebSocket class from `isows`, which binds to
// `globalThis.WebSocket` at *import time* and only falls back to `ws` when no
// native global exists. Clearing the native global here — before any viem
// module is imported — forces that fallback. This is why this file must be the
// first import in the entrypoint.
(globalThis as { WebSocket?: unknown }).WebSocket = undefined;
