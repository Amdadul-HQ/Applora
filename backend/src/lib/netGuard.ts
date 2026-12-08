import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from "undici";
import { allowPrivateNetwork } from "../config.js";
import { badRequest } from "./errors.js";

/**
 * Addresses a user-supplied server (SMTP host, custom AI endpoint) may never resolve to.
 * BlockList parses every IPv6 spelling ("0:0:0:0:0:0:0:1", "::0001", "::ffff:7f00:1") and checks
 * IPv4-mapped IPv6 against the IPv4 rules, which plain string checks got wrong.
 */
const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, including cloud metadata at 169.254.169.254
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["224.0.0.0", 3], // multicast and reserved
] as const)
  blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 127], // unspecified and loopback
  ["64:ff9b::", 96], // NAT64, which can reach IPv4 internals
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
  ["2001:db8::", 32], // documentation
] as const)
  blocked.addSubnet(net, prefix, "ipv6");

function isPrivate(ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) return true; // not an address at all: refuse rather than guess
  return blocked.check(ip, family === 6 ? "ipv6" : "ipv4");
}

/** Resolves a host and refuses it if any address is internal. Returns the addresses so the caller can connect to exactly those. */
export async function resolvePublic(host: string, what = "server"): Promise<LookupAddress[]> {
  const bare = host.replace(/^\[|\]$/g, "");
  const addresses: LookupAddress[] = isIP(bare)
    ? [{ address: bare, family: isIP(bare) }]
    : await lookup(bare, { all: true }).catch(() => []);
  if (addresses.length === 0) throw badRequest(`Couldn't find the ${what} "${host}".`);
  if (allowPrivateNetwork) return addresses;
  if (addresses.some((a) => isPrivate(a.address))) throw badRequest(`That ${what} address isn't allowed.`);
  return addresses;
}

/** Checks a user-supplied host when it's saved. Connections check again at connect time, so later DNS changes don't get around it. */
export async function assertPublicHost(host: string, what = "mail server") {
  await resolvePublic(host, what);
}

/**
 * An HTTP agent whose every connection, including after a redirect, goes only to a public address
 * that was checked at that moment. This closes the gap where DNS is changed after the check.
 */
export const publicOnlyAgent = new Agent({
  connect: {
    lookup(hostname, opts, callback) {
      resolvePublic(hostname, "API")
        .then((addrs) => {
          // Node asks for every address when it races IPv4 and IPv6 ("happy eyeballs").
          if ((opts as { all?: boolean }).all) (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addrs);
          else callback(null, addrs[0]!.address, addrs[0]!.family);
        })
        .catch((err: Error) => callback(err, "", 0));
    },
  },
});

/**
 * fetch for addresses a user typed. A raw IP such as http://127.0.0.1 never goes through a DNS lookup, so it is checked
 * here first; host names are checked inside the agent at connect time. Redirects are refused.
 */
export async function publicFetch(url: string, init: UndiciRequestInit = {}) {
  if (!allowPrivateNetwork) await resolvePublic(new URL(url).hostname, "API");
  return undiciFetch(url, { ...init, redirect: "error", dispatcher: allowPrivateNetwork ? undefined : publicOnlyAgent });
}

export const _isPrivateForTests = isPrivate;
