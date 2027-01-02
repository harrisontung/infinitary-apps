import { describe, expect, it } from "vitest";
import { defaultLinks, linksFromProc, SocketCounts, socketsFromSs } from "./linuxNetwork";

/** `ss -tinpH` (iproute2 6.1), its addresses changed: a download, sshd of another account, a server on this computer. */
const listed = (received: number, rtt: string, retrans = "") =>
  `ESTAB 0      0               10.1.0.4:51234       151.101.1.6:443   users:(("curl",pid=4242,fd=5))
	 cubic wscale:9,7 rto:${Number.parseInt(rtt, 10) + 204} rtt:${rtt}/3.1 ato:40 mss:1400 pmtu:1500 rcvmss:1400 advmss:1448 cwnd:10 bytes_sent:${900 + received / 1000}${retrans} bytes_acked:${901 + received / 1000} bytes_received:${received} segs_out:90 segs_in:800 data_segs_out:4 data_segs_in:790 send 3.3Mbps lastsnd:60 lastrcv:4 lastack:4 pacing_rate 6.7Mbps delivery_rate 1.2Mbps delivered:5 app_limited busy:120ms rcv_rtt:30 rcv_space:14480 rcv_ssthresh:3145728 minrtt:18.25
ESTAB 0      0        [::ffff:10.1.0.4]:22     [::ffff:81.2.69.142]:60210
	 cubic wscale:6,7 rto:236 rtt:35.9/8.2 mss:1400 bytes_sent:99 bytes_received:42 minrtt:31
ESTAB 0      0              127.0.0.1:38110         127.0.0.1:8080  users:(("node",pid=77,fd=21))
	 cubic rto:204 rtt:0.05/0.02 bytes_sent:10 bytes_received:5000000 minrtt:0.01
`;

describe("Linux's own socket list", () => {
  it("counts a program's bytes from one listing to the next, and the answers it got between them", () => {
    const counts = new SocketCounts();
    // What a connection had carried before the app first looked is not now's.
    expect(counts.next(socketsFromSs(listed(5_000_000, "18.5")))).toEqual({
      programs: new Map([[4242, { received: 0, sent: 0 }]]),
      answers: [],
    });
    expect(counts.next(socketsFromSs(listed(28_000_000, "448.5", " bytes_retrans:1400")))).toEqual({
      programs: new Map([[4242, { received: 23_000_000, sent: 23_000 }]]),
      answers: [{ peer: "151.101.1.6", near: false, rttMs: 448.5, leastMs: 18.25, resent: true }],
    });
    // The same addresses carried a new connection since, all of it new.
    expect(counts.next(socketsFromSs(listed(1_000_000, "18.5"))).programs.get(4242)?.received).toBe(
      24_000_000,
    );
    // A program with nothing open any more is gone.
    expect(counts.next([]).programs.size).toBe(0);
  });

  it("reads each link's counts, and the one a container's traffic leaves by", () => {
    const text = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 5000 10 0 0 0 0 0 0 5000 10 0 0 0 0 0 0
  eth0:281404782558 900 0 0 0 0 0 0 62551624488 800 0 0 0 0 0 0
`;
    expect(linksFromProc(text)).toEqual(
      new Map([
        ["lo", { received: 5000, sent: 5000 }],
        ["eth0", { received: 281404782558, sent: 62551624488 }],
      ]),
    );
    const route = `Iface	Destination	Gateway 	Flags	RefCnt	Use	Metric	Mask		MTU	Window	IRTT
eth0	00000000	010011AC	0003	0	0	0	00000000	0	0	0
eth0	000011AC	00000000	0001	0	0	0	0000FFFF	0	0	0
`;
    expect(defaultLinks(route)).toEqual(new Set(["eth0"]));
  });
});
