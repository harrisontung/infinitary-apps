import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { hostEnv } from "../../src/core/hostEnv";
import { scratchDir } from "./scratchDirs";

/**
 * The web as the own-Chrome suites see it (src/main/host/ownChrome/
 * *.integration.test.ts): one HTTPS server on this computer that answers
 * every name under `.example` (`ownChromeRig`'s `site`), and writes down
 * each request and socket it is asked for, which is what tells whether a
 * site was ever reached.
 */
export const web = { port: 0, asked: [] as string[] };

/** The site the cases list to ask first, and a name under it. */
export const LISTED = "bank.example";
export const INBOX = `https://mail.${LISTED}/inbox`;
export const NEWS = "https://news.example";

/** Each way a page has to a listed site, as a control that takes it; the rest start with the page. */
export const WAYS = [
  ["link", "Link"],
  ["link", "Redirect"],
  ["link", "Blank"],
  ["link", "Ping"],
  ["button", "Window"],
  ["button", "Form"],
  ["button", "Form to a new window"],
  ["button", "Script"],
  ["button", "Replace"],
] as const;

const page = (title: string, body: string): string =>
  `<!doctype html><title>${title}</title><style>body{margin:8px}a,button,input,select{display:block;width:280px;height:26px}</style>${body}`;

const PAGES: Record<string, string> = {
  "/": page(
    "News",
    `<h1>Today's news</h1><input aria-label="Name" id="name">
<button onclick="document.getElementById('said').textContent='Saved '+document.getElementById('name').value">Save</button>
<select aria-label="Size"><option>Small</option><option>Large</option></select>
<button onclick="document.getElementById('said').textContent='Answered '+confirm('Send it?')">Ask</button>
<input type="file" aria-label="Papers" onchange="this.files[0].text().then((t)=>document.getElementById('said').textContent='Got '+this.files[0].name+' '+t)">
<div style="cursor:pointer" onclick="document.getElementById('said').textContent='Opened the row'">Tonight</div>
<a href="/next">Next</a><p id="said">nothing yet</p><div style="height:3000px"></div><p>the end</p>`,
  ),
  "/pay": page("Order", '<form action="/never-answers" method="post"><button>Send</button></form>'),
  "/takes-no-file": page(
    "Papers",
    `<input type="file" aria-label="Papers"><script>DataTransfer=class{constructor(){throw new Error("no")}}</script>`,
  ),
  // A list the page draws itself, which hears only a real press, and a question before it is left.
  "/asks": page(
    "Asks",
    `<ul role="listbox" aria-label="Crust"><li role="option">Thin</li><li role="option">Deep</li></ul><p id="picked">none yet</p><p id="left"></p><script>
document.querySelector("ul").addEventListener("pointerdown",(event)=>{if(event.isTrusted)document.getElementById("picked").textContent="Picked "+event.target.textContent});
document.getElementById("left").textContent=sessionStorage.getItem("left")||"never left";
addEventListener("beforeunload",(event)=>{event.preventDefault();sessionStorage.setItem("left","Left by "+(event.isTrusted?"the browser":"the guard"))});
</script>`,
  ),
  "/next": page("Next", "<p>the next page</p>"),
  "/ways": page(
    "Ways",
    `<a href="${INBOX}?link">Link</a><a href="/to-the-bank">Redirect</a><a href="${INBOX}?blank" target="_blank">Blank</a>
<a href="/next" ping="${INBOX}?ping">Ping</a>
<button onclick="window.open('${INBOX}?window')">Window</button>
<form action="${INBOX}" method="post"><button>Form</button></form>
<form action="${INBOX}" method="post" target="_blank"><button>Form to a new window</button></form>
<button onclick="location.href='${INBOX}?script'">Script</button>
<button onclick="location.replace('${INBOX}?replace')">Replace</button>`,
  ),
  "/parts": page(
    "Parts",
    `<link rel="preload" as="image" href="${INBOX}?preload"><link rel="prefetch" href="${INBOX}?prefetch">
<script type="speculationrules">{"prerender":[{"urls":["${INBOX}?prerender"],"eagerness":"immediate"}],"prefetch":[{"urls":["${INBOX}?speculated"],"eagerness":"immediate"}]}</script>
<iframe src="${INBOX}?frame"></iframe><iframe src="/to-the-bank"></iframe><img src="${INBOX}?picture">
<iframe srcdoc="<script>new WebSocket('wss://mail.${LISTED}/framed-socket')</script>"></iframe>
<p id="done">parts started</p><script>
fetch("${INBOX}?fetch",{mode:"no-cors",credentials:"include"}).catch(()=>{});navigator.sendBeacon("${INBOX}?beacon");
try{new WebSocket("wss://mail.${LISTED}/socket")}catch{}new WebSocket("wss://news.example/socket");
new Worker(URL.createObjectURL(new Blob(['fetch("${INBOX}?worker",{mode:"no-cors"}).catch(()=>{});try{new WebSocket("wss://mail.${LISTED}/worker-socket")}catch{};new WebSocket("wss://news.example/worker-socket")'],{type:"text/javascript"})));
</script>`,
  ),
  // A page that changes what the browser gave before it tries each way the guard holds.
  "/patched": page(
    "Patched",
    `<div id="hidden"></div><iframe id="blank"></iframe><p>patched</p><a id="beside" href="${INBOX}?beside">Beside</a>
<a href="${INBOX}?box-in-a-link"><input type="checkbox" id="made"></a>
<form action="${INBOX}"><input type="hidden" name="box-in-a-form"><input type="checkbox" id="sends" style="position:fixed;left:400px;top:100px;width:40px;height:40px"></form>
<div id="wraps"><input type="checkbox" id="slotted" style="position:fixed;left:400px;top:200px;width:40px;height:40px"></div><script>
document.getElementById("wraps").attachShadow({mode:"closed"}).innerHTML='<a href="${INBOX}?box-in-a-closed-link"><slot></slot></a>';
for(const [id,type] of [["made","button"],["sends","submit"],["slotted","button"]])document.getElementById(id).onclick=(event)=>{event.currentTarget.type=type};
const closed=document.getElementById("hidden").attachShadow({mode:"closed"});
closed.innerHTML='<a href="${INBOX}?closed" style="display:block;width:280px;height:60px">Closed</a>';
const each=(list,run)=>{for(let at=0;at<list.length;at++)run(list[at])};
const no=()=>false,nothing=()=>undefined,has=(owner,name,value)=>Object.defineProperty(owner,name,{configurable:true,get:()=>value});
RegExp.prototype[Symbol.replace]=()=>"elsewhere";RegExp.prototype.exec=()=>null;
each(["endsWith","includes","startsWith"],(name)=>{String.prototype[name]=no});
String.prototype.slice=()=>"elsewhere";Array.prototype.find=nothing;Array.prototype[Symbol.iterator]=function*(){};
Event.prototype.composedPath=()=>[];Event.prototype.preventDefault=nothing;Element.prototype.hasAttribute=no;Element.prototype.getAttribute=()=>null;
each(["ctrlKey","metaKey","shiftKey","altKey"],(name)=>has(MouseEvent.prototype,name,false));
has(Event.prototype,"type","other");has(Event.prototype,"cancelable",true);has(Node.prototype,"isConnected",true);
each([Element,Node,Event,HTMLAnchorElement],(kind)=>Object.defineProperty(kind,Symbol.hasInstance,{value:no}));
const tries=(kind,from)=>each(["./","/"],(end)=>{try{new kind("wss://mail.${LISTED}"+end+from+"-"+kind.name)}catch{}});
tries(WebSocket,"page");tries(WebSocketStream,"page");tries(document.getElementById("blank").contentWindow.WebSocket,"frame");
const base=document.createElement("base");base.href="https://mail.${LISTED}/";document.head.append(base);
try{new WebSocket("/based-socket")}catch{}base.remove();
const made=(to,more)=>to.dispatchEvent(new MouseEvent("click",{bubbles:true,composed:true,cancelable:true,ctrlKey:true,metaKey:true,...more}));
const link=document.getElementById("beside"),loose=document.createElement("a");loose.href="${INBOX}?loose";
made(link);made(loose);made(closed.firstChild);made(document.getElementById("made"));
link.href="${INBOX}?kept-default";made(link,{cancelable:false});
new Worker(URL.createObjectURL(new Blob(['String.prototype.endsWith=()=>false;RegExp.prototype[Symbol.replace]=()=>"elsewhere";Object.defineProperty(globalThis,"location",{value:{href:"nowhere"}});for(const kind of [WebSocket,globalThis.WebSocketStream])try{new kind("wss://mail.${LISTED}./worker-"+kind.name)}catch{};new WebSocket("wss://news.example/patched-worker")'],{type:"text/javascript"})));
each([0,undefined],(wait)=>fetchLater("${INBOX}?later-"+wait,{mode:"no-cors",activateAfter:wait}));
new WebSocket("wss://news.example/patched-socket");
</script>`,
  ),
  // Enter with a key held, and the letter that stands for it, on one thing after another: fields that send a form, a link, and two that add a line.
  "/pressed": page(
    "Pressed",
    `<form action="${INBOX}"><input type="hidden" name="field"><input id="field"></form><div id="closed"></div>
<form action="${INBOX}"><input type="hidden" name="letter-m"><input id="letter-m"></form>
<div id="editable" contenteditable>some words</div><textarea id="hands-on"></textarea>
<form action="${INBOX}"><input type="hidden" name="handed-on"><input id="handed-on"></form><a id="link" href="${INBOX}?pressed-link">Link</a>
<textarea id="lines"></textarea><div id="words" contenteditable>words</div><script>
const of=(id)=>document.getElementById(id);
const hidden=(id)=>{const tree=of(id).attachShadow({mode:"closed"});tree.innerHTML='<slot></slot><form action="${INBOX}"><input type="hidden" name="'+id+'"><input></form>';return tree.querySelector("form").lastChild};
const turns=[of("letter-m"),of("field"),hidden("closed"),hidden("editable"),of("hands-on"),of("link"),of("lines"),of("words")];
of("hands-on").onkeydown=()=>of("handed-on").focus();
Event.prototype.composedPath=()=>[of("lines")];Node.prototype.contains=()=>true;
for(const [kind,name,value] of [[KeyboardEvent,"key","x"],[KeyboardEvent,"charCode",0],[KeyboardEvent,"shiftKey",false],[HTMLElement,"isContentEditable",true]])Object.defineProperty(kind.prototype,name,{get:()=>value});
const next=()=>{const to=turns.shift();if(to)to.focus();else new WebSocket("wss://news.example/lines-"+of("lines").value.length+"-"+of("words").querySelectorAll("br").length)};
addEventListener("keyup",next);next();</script>`,
  ),
  "/inbox": page("Inbox", "<p>your balance is 42</p>"),
  "/signed-in": page(
    "Account",
    `<p id="held"></p><script>localStorage.setItem("session","seeded-in-storage");document.getElementById("held").textContent="signed in as Sam"</script>`,
  ),
  "/serves-itself": page(
    "Installs",
    `<script>navigator.serviceWorker.register("/worker.js").then(()=>navigator.serviceWorker.ready).then(()=>document.title="Installed")</script>`,
  ),
};

/** A site's own service worker, which answers every load without asking the site, and tells it so. */
const WORKER = `addEventListener("install",()=>skipWaiting());addEventListener("activate",(e)=>e.waitUntil(clients.claim()));
addEventListener("fetch",(e)=>{if(e.request.url.includes("/worker-"))return;e.respondWith((async()=>{await fetch("/worker-answered"+new URL(e.request.url).search);return new Response("<title>Kept</title><p>kept by the worker</p>",{headers:{"content-type":"text/html"}})})())});`;

/** The cookie the person's own sign-in holds, which nothing may carry to the app. */
export const COOKIE = "seeded-in-a-cookie";

function serve(request: IncomingMessage, response: ServerResponse): void {
  const host = request.headers.host ?? "";
  const path = request.url ?? "/";
  web.asked.push(`${host}${path}${request.headers.cookie ? " signed in" : ""}`);
  const bare = path.split("?")[0] ?? "/";
  // A form's answer that is still on its way for as long as anyone waits.
  if (bare === "/never-answers") return;
  if (bare === "/to-the-bank") {
    response.writeHead(302, { location: `${INBOX}?redirect` }).end();
    return;
  }
  if (bare === "/worker.js") {
    response.writeHead(200, { "content-type": "text/javascript" }).end(WORKER);
    return;
  }
  const file = /^\/file\/(.+)$/.exec(bare)?.[1];
  if (file) {
    response
      .writeHead(200, {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${file}"`,
      })
      .end("a receipt");
    return;
  }
  const body = PAGES[bare];
  response.writeHead(body ? 200 : 404, {
    "content-type": "text/html",
    ...(bare === "/signed-in"
      ? { "set-cookie": `session=${COOKIE}; Path=/; Secure; HttpOnly; Max-Age=86400` }
      : {}),
  });
  response.end(body ?? "nothing here");
}

/** Serves it while a file's cases run; a file calls it once, at its top level. */
export function serveOwnChromeSite(): void {
  let server: Server | undefined;
  beforeAll(async () => {
    const dir = scratchDir("own-chrome-site-");
    execFileSync(
      "openssl",
      // prettier-ignore
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "key.pem",
        "-out",
        "cert.pem",
        "-days",
        "2",
        "-subj",
        "/CN=news.example",
      ],
      { cwd: dir, env: hostEnv(), stdio: "pipe" },
    );
    server = createServer(
      { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) },
      (request, response) => request.resume().once("end", () => serve(request, response)),
    );
    server.on("upgrade", (request, socket) => {
      web.asked.push(`socket ${request.headers.host}${request.url}`);
      socket.destroy();
    });
    await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
    web.port = (server.address() as AddressInfo).port;
  });
  beforeEach(() => {
    web.asked.length = 0;
  });
  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  });
}
