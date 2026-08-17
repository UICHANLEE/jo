import "dotenv/config";
import express from "express";
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VOTE_EVENT, VOTE_MENU_IDS, VOTE_MENU_ITEMS } from "./src/vote-config.js";
import { createVoteStore, VoteStoreError } from "./src/vote-store.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PORT = 8899;
const COOKIE_NAME = "meal_vote_2026";
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const DEV_VOTER_SECRET = "local-memory-vote-secret-only-for-development";
const API_PREFIX = "/2026/api";

const staticRoutes = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/styles.css", "styles.css"],
  ["/src/app.js", "src/app.js"],
  ["/src/allocator.js", "src/allocator.js"],
  ["/src/csv.js", "src/csv.js"],
  ["/data/sample_participants.csv", "data/sample_participants.csv"],
  ["/2026", "vote.html"],
  ["/2026/", "vote.html"],
  ["/2026/results", "vote.html"],
  ["/2026/results/", "vote.html"],
  ["/vote.css", "vote.css"],
  ["/src/vote-app.js", "src/vote-app.js"],
  ["/src/vote-config.js", "src/vote-config.js"],
]);

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const securityHeaders = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.headers = headers;
  }
}

function normalizeHost(value = "") {
  return String(value).trim().toLowerCase();
}

function configuredOrigin() {
  const value = String(process.env.APP_ORIGIN || "").trim().replace(/\/$/, "");
  return value || null;
}

function requestHost(request) {
  const forwarded = String(request.headers["x-forwarded-host"] || "").split(",")[0].trim();
  return forwarded || String(request.headers.host || "").trim();
}

function deploymentHosts() {
  return [
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
  ].map(normalizeHost).filter(Boolean);
}

function isAllowedHost(host) {
  const normalized = normalizeHost(host);
  const appOrigin = configuredOrigin();
  const allowed = new Set(deploymentHosts());
  if (appOrigin) {
    try {
      allowed.add(new URL(appOrigin).host.toLowerCase());
    } catch {
      return false;
    }
  }
  if (allowed.size) return allowed.has(normalized);
  return /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(normalized);
}

function requestOrigin(request) {
  const forwarded = String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const protocol = forwarded === "https" ? "https" : "http";
  return `${protocol}://${requestHost(request)}`;
}

function assertSameOrigin(request) {
  const origin = String(request.headers.origin || "").replace(/\/$/, "");
  const fetchSite = String(request.headers["sec-fetch-site"] || "").toLowerCase();
  const allowed = new Set([configuredOrigin(), requestOrigin(request)].filter(Boolean));
  if (!origin || !allowed.has(origin) || fetchSite === "cross-site") {
    throw new HttpError(403, "허용되지 않은 요청입니다.");
  }
}

function parseCookies(header = "") {
  const values = new Map();
  for (const part of String(header).split(";")) {
    const separator = part.indexOf("=");
    if (separator < 1) continue;
    const key = part.slice(0, separator).trim();
    const rawValue = part.slice(separator + 1).trim();
    try {
      values.set(key, decodeURIComponent(rawValue));
    } catch {
      values.set(key, rawValue);
    }
  }
  return values;
}

function getVoterToken(request) {
  const token = parseCookies(request.headers.cookie).get(COOKIE_NAME);
  return TOKEN_PATTERN.test(token || "") ? token : null;
}

function createVoterToken() {
  return randomBytes(32).toString("hex");
}

function hashVoterToken(token, secret) {
  if (!secret || secret.length < 32) {
    throw new VoteStoreError("VOTER_HASH_SECRET이 필요합니다.", "DATABASE_NOT_CONFIGURED");
  }
  return createHmac("sha256", secret).update(token).digest("hex");
}

function voterCookie(token, request) {
  const isSecure = configuredOrigin()?.startsWith("https://")
    || String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
  return [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/2026",
    "Max-Age=31536000",
    "HttpOnly",
    "SameSite=Strict",
    isSecure ? "Secure" : "",
  ].filter(Boolean).join("; ");
}

function sendJson(response, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    ...securityHeaders,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  response.end(body);
}

async function readJson(request, limit = 1024) {
  const contentType = String(request.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    throw new HttpError(415, "JSON 형식으로 요청해주세요.");
  }
  const declaredLength = Number(request.headers["content-length"] || 0);
  if (Number.isFinite(declaredLength) && declaredLength > limit) {
    throw new HttpError(413, "요청 내용이 너무 큽니다.");
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > limit) throw new HttpError(413, "요청 내용이 너무 큽니다.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "올바른 JSON이 아닙니다.");
  }
}

function resultPayload(rows, storageKind) {
  const totalVotes = rows.reduce((sum, item) => sum + Number(item.voteCount || 0), 0);
  return {
    poll: { ...VOTE_EVENT },
    items: rows,
    totalVotes,
    updatedAt: new Date().toISOString(),
    storage: storageKind === "neon" ? "neon" : "memory",
  };
}

async function handleVoteApi(request, response, pathname, voteStore, voterSecret) {
  if (pathname === `${API_PREFIX}/poll`) {
    if (request.method !== "GET") throw new HttpError(405, "지원하지 않는 요청 방식입니다.", { Allow: "GET" });
    const existingToken = getVoterToken(request);
    const token = existingToken || createVoterToken();
    const voterHash = hashVoterToken(token, voterSecret);
    const [state, results] = await Promise.all([
      voteStore.getState(VOTE_EVENT.slug, voterHash),
      voteStore.getResults(VOTE_EVENT.slug),
    ]);
    sendJson(response, 200, {
      ...resultPayload(results, voteStore.kind),
      open: state.open,
      myVote: state.selectedId,
    }, existingToken ? {} : { "Set-Cookie": voterCookie(token, request) });
    return true;
  }

  if (pathname === `${API_PREFIX}/results`) {
    if (request.method !== "GET") throw new HttpError(405, "지원하지 않는 요청 방식입니다.", { Allow: "GET" });
    const results = await voteStore.getResults(VOTE_EVENT.slug);
    sendJson(response, 200, resultPayload(results, voteStore.kind));
    return true;
  }

  if (pathname === `${API_PREFIX}/vote`) {
    if (request.method !== "PUT") throw new HttpError(405, "지원하지 않는 요청 방식입니다.", { Allow: "PUT" });
    assertSameOrigin(request);
    const token = getVoterToken(request);
    if (!token) throw new HttpError(428, "투표 화면을 새로고침한 뒤 다시 시도해주세요.");
    const payload = await readJson(request);
    const menuId = typeof payload.menuId === "string" ? payload.menuId.trim() : "";
    if (!VOTE_MENU_IDS.has(menuId)) throw new HttpError(422, "선택할 수 없는 메뉴입니다.");
    const voterHash = hashVoterToken(token, voterSecret);
    const saved = await voteStore.saveVote({
      eventSlug: VOTE_EVENT.slug,
      voterHash,
      menuId,
    });
    if (!saved) throw new HttpError(409, "현재 투표가 종료되어 저장할 수 없습니다.");
    const results = await voteStore.getResults(VOTE_EVENT.slug);
    sendJson(response, 200, {
      ok: true,
      myVote: saved.menuId,
      ...resultPayload(results, voteStore.kind),
    });
    return true;
  }

  if (pathname === `${API_PREFIX}/health`) {
    if (request.method !== "GET") throw new HttpError(405, "지원하지 않는 요청 방식입니다.", { Allow: "GET" });
    const health = await voteStore.health();
    const ready = health.ok && voterSecret.length >= 32;
    sendJson(response, ready ? 200 : 503, {
      ok: ready,
      storage: health.kind,
    });
    return true;
  }

  return false;
}

async function serveStatic(request, response, pathname) {
  if (!new Set(["GET", "HEAD"]).has(request.method)) {
    throw new HttpError(405, "지원하지 않는 요청 방식입니다.", { Allow: "GET, HEAD" });
  }
  const relative = staticRoutes.get(pathname);
  if (!relative) throw new HttpError(404, "Not found");
  const filePath = path.resolve(root, relative);
  if (!filePath.startsWith(`${root}${path.sep}`)) throw new HttpError(403, "Forbidden");
  const info = await stat(filePath);
  if (!info.isFile()) throw new HttpError(404, "Not found");
  const body = await readFile(filePath);
  response.writeHead(200, {
    ...securityHeaders,
    "Content-Type": mimeTypes[path.extname(filePath).toLowerCase()] || "application/octet-stream",
    "Cache-Control": "no-store",
    "Content-Length": body.length,
  });
  response.end(request.method === "HEAD" ? undefined : body);
}

function handleError(response, error) {
  if (response.headersSent) {
    response.end();
    return;
  }
  if (error instanceof HttpError) {
    sendJson(response, error.status, { error: error.message }, error.headers);
    return;
  }
  if (error instanceof VoteStoreError) {
    const setupRequired = new Set(["DATABASE_NOT_CONFIGURED", "MIGRATION_REQUIRED"]).has(error.code);
    sendJson(response, 503, {
      error: setupRequired
        ? "투표 데이터베이스 설정과 마이그레이션이 필요합니다."
        : "투표 데이터베이스에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.",
    });
    return;
  }
  const status = error?.code === "ENOENT" ? 404 : 500;
  sendJson(response, status, { error: status === 404 ? "Not found" : "Server error" });
}

export function createApp(options = {}) {
  const voteStore = options.voteStore ?? createVoteStore();
  const voterSecret = options.voterSecret
    ?? process.env.VOTER_HASH_SECRET
    ?? (voteStore.kind === "memory" ? DEV_VOTER_SECRET : "");

  const app = express();
  app.disable("x-powered-by");
  app.use(async (request, response) => {
    try {
      if (!isAllowedHost(requestHost(request))) throw new HttpError(403, "Forbidden");
      const url = new URL(request.url || "/", requestOrigin(request));
      if (url.pathname.startsWith(`${API_PREFIX}/`)) {
        const handled = await handleVoteApi(request, response, url.pathname, voteStore, voterSecret);
        if (!handled) throw new HttpError(404, "Not found");
        return;
      }
      await serveStatic(request, response, url.pathname);
    } catch (error) {
      handleError(response, error);
    }
  });
  return app;
}

export function createAppServer(options = {}) {
  return createServer(createApp(options));
}

export default createApp();

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || DEFAULT_PORT);
  const host = process.env.HOST || "127.0.0.1";
  const voteStore = createVoteStore();
  const server = createAppServer({ voteStore });
  server.listen(port, host, () => {
    const storage = {
      neon: "Neon",
      memory: "로컬 메모리",
      unavailable: "설정 필요",
    }[voteStore.kind] || "설정 필요";
    console.log(`조 편성기: http://${host}:${port}`);
    console.log(`2026 조식 투표: http://${host}:${port}/2026 (${storage})`);
  });
}
