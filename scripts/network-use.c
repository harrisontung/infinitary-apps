/*
 * Reads a Mac's network use for the app (src/core/placed/macNetwork.ts).
 *
 * macOS counts each program's traffic and how long its connections wait for an
 * answer, and tells any account through its NetworkStatistics framework, which
 * `nettop` prints. Apple documents none of it. So these reads have a process of
 * their own, every function is looked up before it is called and every value's
 * type is checked before it is read: a fault here costs the app one reading
 * (docs/helper/network-use.md).
 *
 * It answers each line of its input with one line of JSON:
 *
 *   {"since":81220141,"ports":{"received":91,"sent":20},
 *    "programs":[[662,9000,120]],"answers":[["17.57.1.2",0,23.5,18.25,0]]}
 *
 * - since: when this program began to count, so the app never compares two of them.
 * - ports: bytes through the network ports since it began to count, other links
 *   such as loopback, a tunnel or a virtual machine's bridge left out.
 * - programs: each program's number and the bytes it received and sent over
 *   connections that leave this Mac, closed ones included.
 * - answers: each open TCP connection that sent something since the last line,
 *   and so has a time of now: the far address, 1 when that is a private one,
 *   the smoothed and the least time in milliseconds, and the bytes sent again
 *   since the last line.
 *
 * A part the system did not answer is left out, which is never the same as 0.
 * It ends when its input does, even while a read is held, so it never outlives
 * the app. No name, port number or content is read.
 */
#include <CoreFoundation/CoreFoundation.h>
#include <arpa/inet.h>
#include <ctype.h>
#include <dispatch/dispatch.h>
#include <dlfcn.h>
#include <errno.h>
#include <net/if.h>
#include <net/if_dl.h>
#include <net/if_var.h>
#include <net/route.h>
#include <netinet/in.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/sysctl.h>
#include <time.h>
#include <unistd.h>

#define FRAMEWORK \
  "/System/Library/PrivateFrameworks/NetworkStatistics.framework/NetworkStatistics"

/* An ended program stays listed for this many answers after its last connection closed. */
enum { KEPT_ANSWERS = 5 };

typedef const void *Manager;
typedef const void *Source;

typedef struct Connection {
  struct Connection *next, *before;
  long pid;
  uint64_t received, sent, resent;
  /* What it had sent, and sent again, by the last line. */
  uint64_t told_sent, told_resent;
  double rtt, least;
  char peer[INET6_ADDRSTRLEN];
  bool counted, near;
} Connection;

typedef struct {
  long pid;
  uint64_t received, sent;
  int open, idle;
} Program;

static Connection *connections;
static Program *programs;
static size_t program_count, program_room;
/* A program that could not be listed would read as having used none. */
static bool whole = true;

static Manager manager;
static void (*query)(Manager, void (^)(void));
static dispatch_queue_t reads;
static uint64_t since;

static bool is(CFTypeRef value, CFTypeID type) { return value && CFGetTypeID(value) == type; }

static bool number_in(CFDictionaryRef from, CFStringRef key, CFNumberType type, void *number) {
  CFTypeRef value = CFDictionaryGetValue(from, key);
  return is(value, CFNumberGetTypeID()) && CFNumberGetValue(value, type, number);
}

static bool bytes_in(CFDictionaryRef from, CFStringRef key, uint64_t *bytes) {
  int64_t value;
  if (!number_in(from, key, kCFNumberSInt64Type, &value) || value < 0) return false;
  *bytes = (uint64_t)value;
  return true;
}

/* A network port: Ethernet, Wi-Fi and a phone's tether are all named en and a number. */
static bool is_port(const char *name) {
  return name[0] == 'e' && name[1] == 'n' && isdigit((unsigned char)name[2]);
}

/* A connection that leaves this Mac goes out by a port or through a tunnel over one. */
static bool leaves(CFDictionaryRef counts) {
  int index;
  char name[IF_NAMESIZE];
  if (!number_in(counts, CFSTR("interface"), kCFNumberIntType, &index) || index <= 0) return false;
  if (!if_indextoname((unsigned)index, name)) return false;
  return is_port(name) || strncmp(name, "utun", 4) == 0 || strncmp(name, "ipsec", 5) == 0 ||
         strncmp(name, "ppp", 3) == 0;
}

static bool near4(uint32_t host) {
  return (host >> 24) == 10 || (host >> 20) == 0xac1 || (host >> 16) == 0xc0a8 ||
         (host >> 16) == 0xa9fe || (host >> 22) == (0x64400000 >> 22);
}

static bool peer_of(CFDictionaryRef counts, Connection *connection) {
  CFTypeRef value = CFDictionaryGetValue(counts, CFSTR("remoteAddress"));
  if (!is(value, CFDataGetTypeID())) return false;
  CFIndex length = CFDataGetLength(value);
  struct sockaddr_storage address = {0};
  if (length < (CFIndex)sizeof(struct sockaddr_in) || length > (CFIndex)sizeof address) return false;
  memcpy(&address, CFDataGetBytePtr(value), (size_t)length);
  if (address.ss_family == AF_INET) {
    struct in_addr at = ((struct sockaddr_in *)&address)->sin_addr;
    connection->near = near4(ntohl(at.s_addr));
    return at.s_addr && inet_ntop(AF_INET, &at, connection->peer, sizeof connection->peer);
  }
  if (address.ss_family != AF_INET6 || length < (CFIndex)sizeof(struct sockaddr_in6)) return false;
  struct in6_addr at = ((struct sockaddr_in6 *)&address)->sin6_addr;
  connection->near = IN6_IS_ADDR_LINKLOCAL(&at) || (at.s6_addr[0] & 0xfe) == 0xfc;
  return !IN6_IS_ADDR_UNSPECIFIED(&at) &&
         inet_ntop(AF_INET6, &at, connection->peer, sizeof connection->peer);
}

static Program *program_of(long pid) {
  for (size_t i = 0; i < program_count; i++)
    if (programs[i].pid == pid) return &programs[i];
  if (program_count == program_room) {
    size_t room = program_room ? program_room * 2 : 64;
    Program *grown = realloc(programs, room * sizeof *grown);
    if (!grown) return NULL;
    programs = grown;
    program_room = room;
  }
  programs[program_count] = (Program){.pid = pid};
  return &programs[program_count++];
}

static void counted(Connection *connection, CFDictionaryRef counts) {
  if (!is(counts, CFDictionaryGetTypeID()) || !leaves(counts)) return;
  long pid;
  uint64_t received, sent;
  if (!number_in(counts, CFSTR("processID"), kCFNumberLongType, &pid) || pid < 0 ||
      !bytes_in(counts, CFSTR("rxBytes"), &received) || !bytes_in(counts, CFSTR("txBytes"), &sent)) {
    whole = false;
    return;
  }
  if (!connection->counted) {
    Program *opened = program_of(pid);
    if (!opened) {
      whole = false;
      return;
    }
    connection->counted = true;
    connection->pid = pid;
    opened->open++;
  }
  /* A connection handed on keeps counting for the program it was first seen with. */
  Program *program = program_of(connection->pid);
  if (!program) return;
  if (received > connection->received) program->received += received - connection->received;
  if (sent > connection->sent) program->sent += sent - connection->sent;
  connection->received = received;
  connection->sent = sent;
  double rtt, least;
  connection->rtt = 0;
  if (!number_in(counts, CFSTR("rttAverage"), kCFNumberDoubleType, &rtt) ||
      !number_in(counts, CFSTR("rttMinimum"), kCFNumberDoubleType, &least) ||
      !bytes_in(counts, CFSTR("txRetransmittedBytes"), &connection->resent) || !peer_of(counts, connection))
    return;
  /* The framework answers in seconds; a minute is no answer's time. */
  if (!(rtt > 0 && rtt < 60) || !(least > 0 && least < 60)) return;
  connection->rtt = rtt * 1e3;
  connection->least = least * 1e3;
}

static void closed(Connection *connection) {
  if (connection->counted) {
    Program *program = program_of(connection->pid);
    if (program) program->open--;
  }
  if (connection->before) connection->before->next = connection->next;
  else connections = connection->next;
  if (connection->next) connection->next->before = connection->before;
  free(connection);
}

static bool watch(void) {
  void *framework = dlopen(FRAMEWORK, RTLD_LAZY | RTLD_LOCAL);
  if (!framework) return false;
  Manager (*create)(CFAllocatorRef, dispatch_queue_t, void (^)(Source, void *)) =
      dlsym(framework, "NStatManagerCreate");
  void (*add_tcp)(Manager, int, int) = dlsym(framework, "NStatManagerAddAllTCPWithFilter");
  void (*add_udp)(Manager, int, int) = dlsym(framework, "NStatManagerAddAllUDPWithFilter");
  void (*on_counts)(Source, void (^)(CFDictionaryRef)) =
      dlsym(framework, "NStatSourceSetCountsBlock");
  void (*on_removed)(Source, void (^)(void)) = dlsym(framework, "NStatSourceSetRemovedBlock");
  query = dlsym(framework, "NStatManagerQueryAllSourcesUpdate");
  if (!create || !add_tcp || !add_udp || !on_counts || !on_removed || !query) return false;
  manager = create(kCFAllocatorDefault, reads, ^(Source source, void *unused) {
    (void)unused;
    Connection *connection = calloc(1, sizeof *connection);
    if (!connection) {
      whole = false;
      return;
    }
    connection->next = connections;
    if (connections) connections->before = connection;
    connections = connection;
    on_counts(source, ^(CFDictionaryRef counts) { counted(connection, counts); });
    on_removed(source, ^{ closed(connection); });
  });
  if (!manager) return false;
  add_tcp(manager, 0, 0);
  add_udp(manager, 0, 0);
  return true;
}

/*
 * macOS gives an ordinary account each port's count within 4 GB, where it
 * starts again from 0. So each line adds what passed since the last one.
 */
static bool read_ports(uint64_t *received, uint64_t *sent) {
  static struct {
    bool seen;
    uint32_t in, out;
  } last[256];
  static uint64_t in, out;
  int mib[] = {CTL_NET, PF_ROUTE, 0, 0, NET_RT_IFLIST2, 0};
  size_t size = 0;
  if (sysctl(mib, 6, NULL, &size, NULL, 0) != 0) return false;
  size += size / 4;
  char *list = malloc(size);
  if (!list) return false;
  bool any = false, known = true;
  if (sysctl(mib, 6, list, &size, NULL, 0) == 0)
    for (size_t at = 0; at + sizeof(struct if_msghdr) <= size;) {
      struct if_msghdr2 *port = (struct if_msghdr2 *)(list + at);
      if (port->ifm_msglen == 0) break;
      char name[IF_NAMESIZE];
      if (port->ifm_type == RTM_IFINFO2 && at + sizeof *port <= size && port->ifm_index < 256 &&
          if_indextoname(port->ifm_index, name) && is_port(name)) {
        uint32_t now_in = (uint32_t)port->ifm_data.ifi_ibytes;
        uint32_t now_out = (uint32_t)port->ifm_data.ifi_obytes;
        if (last[port->ifm_index].seen) {
          uint32_t came = now_in - last[port->ifm_index].in, went = now_out - last[port->ifm_index].out;
          /* A port taken away and back counts from 0 too: what passed is then unknown. */
          if (came > INT32_MAX || went > INT32_MAX) known = false;
          else in += came, out += went;
        }
        last[port->ifm_index].seen = any = true;
        last[port->ifm_index].in = now_in;
        last[port->ifm_index].out = now_out;
      }
      at += port->ifm_msglen;
    }
  free(list);
  *received = in;
  *sent = out;
  return any && known;
}

static void answer(bool has_programs) {
  uint64_t received, sent;
  printf("{\"since\":%llu", since);
  if (read_ports(&received, &sent))
    printf(",\"ports\":{\"received\":%llu,\"sent\":%llu}", received, sent);
  if (has_programs && whole) {
    fputs(",\"programs\":[", stdout);
    size_t kept = 0;
    for (size_t i = 0; i < program_count; i++) {
      Program program = programs[i];
      printf("%s[%ld,%llu,%llu]", i ? "," : "", program.pid, program.received, program.sent);
      program.idle = program.open > 0 ? 0 : program.idle + 1;
      if (program.idle < KEPT_ANSWERS) programs[kept++] = program;
    }
    program_count = kept;
    fputs("],\"answers\":[", stdout);
    bool first = true;
    for (Connection *one = connections; one; one = one->next) {
      bool now = one->counted && one->rtt > 0 && one->sent > one->told_sent;
      if (now)
        printf("%s[\"%s\",%d,%.3f,%.3f,%llu]", first ? "" : ",", one->peer, one->near, one->rtt,
               one->least, one->resent - one->told_resent);
      if (now) first = false;
      one->told_sent = one->sent;
      one->told_resent = one->resent;
    }
    putchar(']');
  }
  fputs("}\n", stdout);
  if (fflush(stdout) != 0) _exit(0);
}

static void asked_once(void) {
  if (!manager) {
    answer(false);
    return;
  }
  whole = true;
  query(manager, ^{ answer(true); });
}

int main(void) {
  /* The reads have a queue of their own, so this thread hears the input end while one is held. */
  reads = dispatch_queue_create("reads", DISPATCH_QUEUE_SERIAL);
  since = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
  dispatch_async(reads, ^{
    if (!watch()) manager = NULL;
  });
  char asked[64];
  for (;;) {
    ssize_t count = read(STDIN_FILENO, asked, sizeof asked);
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) _exit(0);
    for (ssize_t i = 0; i < count; i++)
      if (asked[i] == '\n') dispatch_async(reads, ^{ asked_once(); });
  }
}
