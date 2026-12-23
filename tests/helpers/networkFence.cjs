"use strict";

/**
 * The network fence of a test run: Node's `net`, `tls` and `dns` answer
 * only this computer. A connection to loopback or a local socket path goes
 * through; any other address fails as a closed port does (`ECONNREFUSED`),
 * and any other name as one that does not exist (`ENOTFOUND`), so the code
 * under test takes its own failure path. Only the message says why.
 *
 * It is plain CommonJS because `NODE_OPTIONS=--require` loads it before an
 * app or a child process runs a line of its own, and Electron's Node reads
 * no TypeScript. tests/helpers/closedRun.ts hands it to every process a run
 * starts, and its live lanes (`LIVE_LANES` there) never load it.
 */

const INSTALLED = Symbol.for("infinitary.networkFence");

const REFUSED = "closed by the test run's network fence (tests/helpers/networkFence.cjs)";

function isLoopback(host) {
  if (host === undefined || host === null || host === "") return true;
  const name = String(host)
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name === "::1" ||
    name === "0.0.0.0" ||
    name === "::" ||
    /^127\.\d+\.\d+\.\d+$/.test(name) ||
    /^::ffff:127\.\d+\.\d+\.\d+$/.test(name)
  );
}

/** Where a `Socket.connect` call goes: a path, or a host and port. */
function destination(args) {
  // net.connect hands Socket.connect its already-normalized `[options, callback]`.
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  if (first !== null && typeof first === "object") {
    return first.path ? { path: first.path } : { host: first.host, port: first.port };
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return { path: first };
  return { host: typeof second === "string" ? second : undefined, port: first };
}

function refusedConnect(host, port) {
  return Object.assign(new Error(`connect ECONNREFUSED ${host}:${port} - ${REFUSED}`), {
    code: "ECONNREFUSED",
    errno: -61,
    syscall: "connect",
    address: host,
    port: Number(port),
  });
}

function notFound(host) {
  return Object.assign(new Error(`getaddrinfo ENOTFOUND ${host} - ${REFUSED}`), {
    code: "ENOTFOUND",
    errno: -3008,
    syscall: "getaddrinfo",
    hostname: host,
  });
}

function install() {
  const net = require("node:net");
  const dns = require("node:dns");

  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function fencedConnect(...args) {
    const to = destination(args);
    if (to.path || isLoopback(to.host)) return connect.apply(this, args);
    const error = refusedConnect(to.host, to.port);
    // A socket that fails to connect reports it on its next turn, never inside the call.
    process.nextTick(() => this.destroy(error));
    return this;
  };

  const fencedName = (name) =>
    name !== undefined && !isLoopback(name) && net.isIP(String(name)) === 0;

  const lookup = dns.lookup;
  dns.lookup = Object.assign(function fencedLookup(name, ...rest) {
    if (!fencedName(name)) return lookup.call(this, name, ...rest);
    const done = rest.find((arg) => typeof arg === "function");
    process.nextTick(() => done?.(notFound(name)));
    return {};
  }, lookup);
  const lookupAsync = dns.promises.lookup;
  dns.promises.lookup = function fencedLookupAsync(name, ...rest) {
    return fencedName(name)
      ? Promise.reject(notFound(name))
      : lookupAsync.call(this, name, ...rest);
  };

  // Every other resolver asks a name server, never this computer's own names.
  for (const method of [
    "resolve",
    "resolve4",
    "resolve6",
    "resolveAny",
    "resolveCaa",
    "resolveCname",
    "resolveMx",
    "resolveNaptr",
    "resolveNs",
    "resolvePtr",
    "resolveSoa",
    "resolveSrv",
    "resolveTxt",
    "reverse",
  ]) {
    dns[method] = function fencedResolve(name, ...rest) {
      const done = rest.find((arg) => typeof arg === "function");
      process.nextTick(() => done?.(notFound(name)));
    };
    dns.promises[method] = (name) => Promise.reject(notFound(name));
  }
}

if (!globalThis[INSTALLED]) {
  globalThis[INSTALLED] = true;
  install();
}

module.exports = { isLoopback };
