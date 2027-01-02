import koffi from "koffi";
import type { NetworkBytes, NetworkReader } from "./networkPass";

/** `MIB_IF_ROW2` on 64-bit Windows, and the fields read of it. */
const ROW_BYTES = 1352;
const ROW = {
  luid: 0,
  addressLength: 1056,
  permanentAddress: 1092,
  flags: 1152,
  status: 1156,
  inOctets: 1208,
  outOctets: 1280,
} as const;
/** `InterfaceAndOperStatusFlags`: real hardware, and a filter that repeats a port's own counts. */
const HARDWARE = 0x01;
const FILTER = 0x02;
/** `IfOperStatusUp`. */
const UP = 1;
/** `MIB_IF_TABLE2`'s first row, after its count. */
const FIRST_ROW = 8;

/**
 * The network ports among Windows' interfaces: hardware that is up. A virtual
 * computer's port and the faster card that carries it count the same bytes
 * under one hardware address, so the larger of the two stands for both.
 */
export function portsFromIfTable(rows: Buffer): Map<string, NetworkBytes> {
  const ports = new Map<string, NetworkBytes>();
  for (let at = 0; at + ROW_BYTES <= rows.length; at += ROW_BYTES) {
    const flags = rows.readUInt8(at + ROW.flags);
    if (!(flags & HARDWARE) || flags & FILTER || rows.readUInt32LE(at + ROW.status) !== UP)
      continue;
    const length = Math.min(32, rows.readUInt32LE(at + ROW.addressLength));
    const address = at + ROW.permanentAddress;
    const name = length
      ? rows.toString("hex", address, address + length)
      : String(rows.readBigUInt64LE(at + ROW.luid));
    const bytes = {
      received: Number(rows.readBigUInt64LE(at + ROW.inOctets)),
      sent: Number(rows.readBigUInt64LE(at + ROW.outOctets)),
    };
    const other = ports.get(name);
    if (!other || other.received + other.sent < bytes.received + bytes.sent) ports.set(name, bytes);
  }
  return ports;
}

function open() {
  const iphlpapi = koffi.load("iphlpapi.dll");
  return {
    // i18n-exempt: a C declaration the system library is called by
    table: iphlpapi.func("uint32_t __stdcall GetIfTable2(_Out_ void **table)"),
    // i18n-exempt: a C declaration the system library is called by
    free: iphlpapi.func("void __stdcall FreeMibTable(void *table)"),
  };
}

/**
 * Windows' own counts of its network ports, which it gives any account. It
 * gives a program's traffic to administrators only, so what this answers never
 * names a program (docs/helper/network-use.md).
 */
export function windowsNetwork(): NetworkReader {
  let native: ReturnType<typeof open> | undefined;
  let ended = false;
  return {
    read: async () => {
      if (ended) return undefined;
      try {
        native ??= open();
        const out: [unknown] = [null];
        if (native.table(out) !== 0 || !out[0]) return undefined;
        try {
          const count: number = koffi.decode(out[0], "uint32_t");
          const rows: Uint8Array = koffi.decode(
            out[0],
            FIRST_ROW,
            // Without a hint: with one, koffi keeps a new type at every call for good.
            koffi.array("uint8_t", count * ROW_BYTES),
          );
          const at = performance.now();
          const ports = portsFromIfTable(Buffer.from(rows));
          return ports.size ? { at, counter: "windows", ports } : undefined;
        } finally {
          native.free(out[0]);
        }
      } catch {
        return undefined;
      }
    },
    dispose: () => {
      ended = true;
    },
  };
}
