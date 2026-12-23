import http from "node:http";
import https from "node:https";

import { isLiveBrowserRequest, proxyLiveBrowserRequest, proxyLiveBrowserUpgrade } from "./live-browser-proxy.js";
import { handleSharingRoute, hasSession, refuseWithoutSession } from "./sharing.js";
import { readFileSync } from "node:fs";

import { ApiError } from "./errors.js";
import { renderComplianceReportCsv, renderComplianceReportHtml } from "./compliance-report.js";
import { isPersonName } from "./service.js";

const dashboardHtml = readFileSync(new URL("./public/dashboard.html", import.meta.url), "utf8");
const dashboardCss = readFileSync(new URL("./public/dashboard.css", import.meta.url), "utf8");
const dashboardJs = readFileSync(new URL("./public/dashboard.js", import.meta.url), "utf8");
const plainFailureJs = readFileSync(new URL("../shared/plain-failure.js", import.meta.url), "utf8");
const paceSentenceJs = readFileSync(new URL("../shared/pace-sentence.js", import.meta.url), "utf8");
const progressChartJs = readFileSync(new URL("../shared/progress-chart.js", import.meta.url), "utf8");

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "content-type": "application/json"
  });
  response.end(JSON.stringify(payload));
}

function sendText(response, statusCode, payload, contentType) {
  response.writeHead(statusCode, {
    "content-type": contentType
  });
  response.end(payload);
}

function sendError(response, statusCode, code, message, details = null) {
  sendJson(response, statusCode, {
    error: {
      code,
      message,
      ...(details ?? {})
    }
  });
}

async function readJson(request) {
  const chunks = [];

  for await (const chunk of request) {
    chunks.push(chunk);
  }

  if (chunks.length === 0) {
    return {};
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "bad_request", "request body must be valid JSON");
  }
}

export function createRequestHandler({ service, healthcheck = null }) {
  return async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host ?? "localhost"}`);

    try {
      if (request.method === "GET" && url.pathname === "/healthz") {
        if (healthcheck) {
          await healthcheck();
        }
        sendJson(response, 200, { ok: true });
        return;
      }

      if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/dashboard")) {
        sendText(response, 200, dashboardHtml, "text/html; charset=utf-8");
        return;
      }

      if (request.method === "GET" && url.pathname === "/dashboard.css") {
        sendText(response, 200, dashboardCss, "text/css; charset=utf-8");
        return;
      }

      if (request.method === "GET" && url.pathname === "/dashboard.js") {
        sendText(response, 200, dashboardJs, "text/javascript; charset=utf-8");
        return;
      }

      if (request.method === "GET" && url.pathname === "/progress-chart.js") {
        sendText(response, 200, progressChartJs, "text/javascript; charset=utf-8");
        return;
      }
      if (request.method === "GET" && url.pathname === "/pace-sentence.js") {
        sendText(response, 200, paceSentenceJs, "text/javascript; charset=utf-8");
        return;
      }
      if (request.method === "GET" && url.pathname === "/plain-failure.js") {
        sendText(response, 200, plainFailureJs, "text/javascript; charset=utf-8");
        return;
      }

      if (request.method === "GET" && url.pathname === "/people") {
        sendJson(response, 200, await service.listPeople());
        return;
      }

      if (request.method === "GET" && url.pathname === "/reports/portfolio") {
        sendJson(response, 200, await service.portfolio());
        return;
      }

      if (request.method === "GET" && url.pathname === "/reports/compliance") {
        const query = Object.fromEntries(url.searchParams.entries());
        if (query.format === "findings-csv") {
          sendText(response, 200, await service.complianceFindingsCsv(query), "text/csv; charset=utf-8");
          return;
        }
        const report = await service.complianceReport(query);
        if (query.format === "csv") {
          sendText(response, 200, renderComplianceReportCsv(report), "text/csv; charset=utf-8");
        } else if (query.format === "html") {
          sendText(response, 200, renderComplianceReportHtml(report, {
            // The same rule as a decision's name; anything else is left off.
            preparedBy: isPersonName(query.prepared_by) ? query.prepared_by.trim().slice(0, 120) : null
          }), "text/html; charset=utf-8");
        } else {
          sendJson(response, 200, report);
        }
        return;
      }

      if (request.method === "POST" && url.pathname === "/scan-targets/reported-issues") {
        sendJson(response, 201, await service.reportIssue(await readJson(request)));
        return;
      }

      const reportedMatch = /^\/reported-issues\/([0-9a-f-]{36})$/i.exec(url.pathname);
      if (request.method === "PUT" && reportedMatch) {
        sendJson(response, 200, await service.updateReportedIssue({ ...(await readJson(request)), id: reportedMatch[1] }));
        return;
      }

      if (request.method === "PUT" && url.pathname === "/scan-targets/manual-reviews") {
        sendJson(response, 200, await service.setManualReview(await readJson(request)));
        return;
      }

      if (request.method === "PUT" && url.pathname === "/scan-targets/schedule") {
        sendJson(response, 200, await service.setRescanSchedule(await readJson(request)));
        return;
      }

      if (request.method === "GET" && url.pathname === "/scan-targets") {
        sendJson(response, 200, await service.listScanTargets(Object.fromEntries(url.searchParams.entries())));
        return;
      }

      if (request.method === "PUT" && url.pathname === "/scan-targets") {
        sendJson(response, 200, await service.upsertScanTarget(await readJson(request)));
        return;
      }

      if (request.method === "POST" && url.pathname === "/scan-runs") {
        sendJson(response, 202, await service.createScanRun(await readJson(request), "full"));
        return;
      }

      if (request.method === "POST" && url.pathname === "/scan-runs/rescan-page") {
        sendJson(response, 202, await service.createScanRun(await readJson(request), "page"));
        return;
      }

      if (request.method === "POST" && url.pathname === "/scan-runs/rescan-path") {
        sendJson(response, 202, await service.createScanRun(await readJson(request), "path"));
        return;
      }

      if (request.method === "GET" && url.pathname === "/scan-runs") {
        sendJson(response, 200, await service.listScanRuns(Object.fromEntries(url.searchParams.entries())));
        return;
      }

      if (request.method === "GET" && url.pathname === "/compliance-profiles") {
        sendJson(response, 200, await service.listComplianceProfiles());
        return;
      }

      const scanRunFindingsMatch = url.pathname.match(/^\/scan-runs\/([0-9a-f-]+)\/findings$/i);
      if (request.method === "GET" && scanRunFindingsMatch) {
        sendJson(
          response,
          200,
          await service.listRunFindings(
            scanRunFindingsMatch[1],
            Object.fromEntries(url.searchParams.entries())
          )
        );
        return;
      }

      const scanRunHvtGroupsMatch = url.pathname.match(/^\/scan-runs\/([0-9a-f-]+)\/hvt-groups$/i);
      if (request.method === "GET" && scanRunHvtGroupsMatch) {
        sendJson(
          response,
          200,
          await service.listRunHvtGroups(
            scanRunHvtGroupsMatch[1],
            Object.fromEntries(url.searchParams.entries())
          )
        );
        return;
      }

      const pagesMatch = url.pathname.match(/^\/scan-runs\/([0-9a-f-]+)\/pages$/i);
      if (request.method === "GET" && pagesMatch) {
        sendJson(response, 200, await service.listRunPages(pagesMatch[1]));
        return;
      }

      const documentsMatch = url.pathname.match(/^\/scan-runs\/([0-9a-f-]+)\/documents$/i);
      if (request.method === "GET" && documentsMatch) {
        sendJson(response, 200, await service.listRunDocuments(documentsMatch[1]));
        return;
      }

      const reviewMatch = url.pathname.match(/^\/scan-runs\/([0-9a-f-]+)\/review-items$/i);
      if (request.method === "GET" && reviewMatch) {
        sendJson(response, 200, await service.listRunReviewItems(reviewMatch[1]));
        return;
      }

      const cancelMatch = url.pathname.match(/^\/scan-runs\/([0-9a-f-]+)\/cancel$/i);
      if (request.method === "POST" && cancelMatch) {
        sendJson(response, 200, await service.cancelScanRun(cancelMatch[1]));
        return;
      }

      const scanRunMatch = url.pathname.match(/^\/scan-runs\/([0-9a-f-]+)$/i);
      if (request.method === "DELETE" && scanRunMatch) {
        await service.deleteScanRun(scanRunMatch[1], url.searchParams.get("deleted_by"));
        response.writeHead(204);
        response.end();
        return;
      }

      if (request.method === "GET" && scanRunMatch) {
        sendJson(response, 200, await service.getScanRun(scanRunMatch[1]));
        return;
      }

      if (request.method === "GET" && url.pathname === "/findings") {
        sendJson(response, 200, await service.listFindings(Object.fromEntries(url.searchParams.entries())));
        return;
      }

      const findingMatch = url.pathname.match(/^\/findings\/([0-9a-f-]+)$/i);
      if (request.method === "GET" && findingMatch) {
        sendJson(response, 200, await service.getFinding(findingMatch[1]));
        return;
      }

      const findingEvidenceMatch = url.pathname.match(/^\/findings\/([0-9a-f-]+)\/evidence$/i);
      if (request.method === "GET" && findingEvidenceMatch) {
        sendJson(response, 200, { shots: await service.getFindingEvidence(findingEvidenceMatch[1]) });
        return;
      }

      const runEvidenceMatch = url.pathname.match(/^\/scan-runs\/([0-9a-f-]+)\/evidence$/i);
      if (request.method === "GET" && runEvidenceMatch) {
        sendJson(response, 200, { pairs: await service.listRunEvidencePairs(runEvidenceMatch[1]) });
        return;
      }

      const nextPacketMatch = url.pathname.match(/^\/scan-runs\/([0-9a-f-]+)\/review-packets\/next$/i);
      if (request.method === "POST" && nextPacketMatch) {
        sendJson(response, 200, await service.nextReviewPacket(nextPacketMatch[1], await readJson(request)));
        return;
      }

      const packetsMatch = url.pathname.match(/^\/scan-runs\/([0-9a-f-]+)\/review-packets$/i);
      if (request.method === "GET" && packetsMatch) {
        sendJson(response, 200, await service.listReviewPackets(packetsMatch[1]));
        return;
      }

      const verdictMatch = url.pathname.match(/^\/review-packets\/([0-9a-f-]{36})\/verdict$/i);
      if (request.method === "PUT" && verdictMatch) {
        sendJson(response, 200, await service.judgeReviewPacket(verdictMatch[1], await readJson(request)));
        return;
      }

      const packetImageMatch = url.pathname.match(/^\/packet-images\/([0-9a-f-]{36})\.jpg$/i);
      if (request.method === "GET" && packetImageMatch) {
        const image = await service.getPacketImage(packetImageMatch[1]);
        if (image == null) {
          throw new ApiError(404, "not_found", "picture not found");
        }
        response.writeHead(200, { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" });
        response.end(image);
        return;
      }

      const evidenceImageMatch = url.pathname.match(/^\/evidence\/([0-9a-f-]{36})\.jpg$/i);
      if (request.method === "GET" && evidenceImageMatch) {
        const image = await service.getEvidenceImage(evidenceImageMatch[1]);
        if (image == null) {
          throw new ApiError(404, "not_found", "picture not found");
        }
        response.writeHead(200, { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" });
        response.end(image);
        return;
      }

      const findingStatusMatch = url.pathname.match(/^\/findings\/([0-9a-f-]+)\/status$/i);
      if (request.method === "PATCH" && findingStatusMatch) {
        const body = await readJson(request);
        const { changed_by: changedBy, ...statusUpdate } = body;
        sendJson(
          response,
          200,
          await service.updateFindingStatus(
            findingStatusMatch[1],
            statusUpdate,
            changedBy ? { changedBy } : undefined
          )
        );
        return;
      }

      sendError(response, 404, "not_found", "route not found");
    } catch (error) {
      if (error instanceof ApiError) {
        sendError(response, error.statusCode, error.code, error.message, error.details);
        return;
      }

      sendError(response, 500, "internal_error", error.message);
    }
  };
}

// One entrance to the app. The local entrance (requireSession false) trusts its
// caller; the shared entrance requires a session from an invite for everything
// but /join. Both can issue invites when given an access control.
export function createServer({
  liveBrowserUpstream = null,
  access = null,
  shareUrl = null,
  requireSession = false,
  tls = null,
  unavailable = () => null,
  ...options
}) {
  const handler = createRequestHandler(options);
  const listener = async (request, response) => {
    const reason = unavailable();
    if (reason) {
      if ((request.url ?? "").startsWith("/dashboard")) {
        response.writeHead(503, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><title>WCAG-Guide needs a database update</title></head><body><main><h1>WCAG-Guide needs a database update</h1><p>${reason.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</p></main></body></html>`);
      } else {
        sendError(response, 503, "database_not_migrated", reason);
      }
      return;
    }
    if (access && await handleSharingRoute(request, response, { access, shareUrl, requireSession })) {
      return;
    }
    if (requireSession && !hasSession(access, request)) {
      refuseWithoutSession(request, response);
      return;
    }
    if (liveBrowserUpstream && isLiveBrowserRequest(request.url)) {
      proxyLiveBrowserRequest(liveBrowserUpstream, request, response);
      return;
    }
    handler(request, response);
  };
  const server = tls ? https.createServer(tls, listener) : http.createServer(listener);
  server.on("upgrade", (request, socket, head) => {
    if (requireSession && !hasSession(access, request)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    if (liveBrowserUpstream && isLiveBrowserRequest(request.url)) {
      proxyLiveBrowserUpgrade(liveBrowserUpstream, request, socket, head);
      return;
    }
    socket.destroy();
  });
  return server;
}
