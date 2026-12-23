import { randomUUID } from "node:crypto";

function clone(value) {
  return structuredClone(value);
}

function compareIsoDesc(left, right, field) {
  const leftValue = left[field] ?? "";
  const rightValue = right[field] ?? "";
  return rightValue.localeCompare(leftValue) || right.id.localeCompare(left.id);
}

function mapScanTarget(record) {
  return {
    id: record.id,
    siteKey: record.siteKey,
    environment: record.environment,
    branch: record.branch,
    baseUrl: record.baseUrl,
    rescanEveryDays: record.rescanEveryDays ?? null
  };
}

function mapRunRecord(record) {
  return {
    id: record.id,
    scanTargetId: record.scanTargetId,
    mode: record.mode,
    state: record.state,
    reason: record.reason ?? null,
    attention: record.attention ?? null,
    cancelRequestedAt: record.cancelRequestedAt ?? null,
    failureReason: record.failureReason ?? null,
    stopReason: record.stopReason ?? null,
    pagesFailed: record.pagesFailed ?? [],
    pagesMissingStyles: record.pagesMissingStyles ?? [],
    brokenLinks: record.brokenLinks ?? [],
    pagesLostText: record.pagesLostText ?? [],
    pagesSkippedByRobots: record.pagesSkippedByRobots ?? [],
    sitemapUrls: record.sitemapUrls ?? 0,
    detailsCollected: Boolean(record.detailsCollected),
    scanOptions: clone(record.scanOptions ?? {}),
    scannerContext: clone(record.scannerContext ?? {}),
    pagesScanned: record.pagesScanned ?? 0,
    lastPageUrl: record.lastPageUrl ?? null,
    findingsTotal: record.findingsTotal ?? 0,
    newCount: record.newCount ?? 0,
    resolvedCount: record.resolvedCount ?? 0,
    persistentCount: record.persistentCount ?? 0,
    complianceProfile: record.complianceProfile ?? null,
    startedAt: record.startedAt,
    completedAt: record.completedAt ?? null
  };
}

function mapFindingRecord(record) {
  return {
    id: record.id,
    scanTargetId: record.scanTargetId,
    fingerprint: record.fingerprint,
    ruleId: record.ruleId,
    severity: record.severity,
    status: record.status,
    ignoreExpiresAt: record.ignoreExpiresAt ?? null,
    ruleMetadata: record.ruleMetadata ?? null
  };
}

function mapInstanceRecord(record) {
  return {
    id: record.id,
    findingId: record.findingId,
    scanRunId: record.scanRunId,
    pageId: record.pageId,
    pageUrl: record.rawUrl,
    normalizedUrl: record.normalizedUrl,
    selector: record.rawSelector ?? record.normalizedSelector,
    snippet: record.snippet ?? "",
    failureSummary: record.failureSummary ?? null,
    detectedAt: record.detectedAt,
    diffStatus: record.diffStatus ?? null
  };
}

export class InMemoryRepository {
  constructor(initialState = {}, options = {}) {
    this.scanTargets = new Map();
    this.scanRuns = new Map();
    this.findings = new Map();
    this.findingInstances = new Map();
    this.statusEvents = new Map();
    this.ruleMetadata = new Map();
    this.reviewItems = (initialState.reviewItems ?? []).map(clone);
    this.documents = (initialState.documents ?? []).map(clone);
    this.runPages = (initialState.runPages ?? []).map(clone);
    this.evidence = (initialState.evidence ?? []).map(clone);
    // Each image is { id, image } with the picture in base64.
    this.reviewPackets = (initialState.reviewPackets ?? []).map(clone);
    this.options = {
      failStatusUpdateTransaction: false,
      ...options
    };

    for (const record of initialState.scanTargets ?? []) {
      this.scanTargets.set(record.id, clone(record));
    }
    for (const record of initialState.scanRuns ?? []) {
      this.scanRuns.set(record.id, clone(record));
    }
    for (const record of initialState.findings ?? []) {
      this.findings.set(record.id, clone(record));
    }
    for (const record of initialState.ruleMetadata ?? []) {
      this.ruleMetadata.set(record.ruleId, clone(record));
    }
    for (const record of initialState.findingInstances ?? []) {
      this.findingInstances.set(record.id, clone(record));
    }
    for (const record of initialState.statusEvents ?? []) {
      this.statusEvents.set(record.id, clone(record));
    }
  }

  async listFindingEvidence(findingId) {
    return this.evidence
      .filter((row) => row.findingId === findingId)
      .map(({ findingId: _ignored, image, ...row }) => ({ ...row, has_image: image != null, width: row.width ?? null, height: row.height ?? null }));
  }

  async listRunEvidencePairs(scanRunId) {
    return this.evidence
      .filter((row) => row.scan_run_id === scanRunId && row.state === "absent")
      .map((after) => {
        const before = this.evidence.find((row) => row.cause_key === after.cause_key && row.state === "present" && row.scan_run_id !== scanRunId);
        return {
          cause_key: after.cause_key, rule_id: after.rule_id, page_url: after.page_url, selector: after.selector,
          after_id: after.id, after_state: after.state, after_has_image: after.image != null,
          before_id: before?.id ?? null, before_run_id: before?.scan_run_id ?? null, before_has_image: before?.image != null,
          finding_id: after.findingId ?? null
        };
      });
  }

  async listReviewPackets(scanRunId) {
    return this.reviewPackets
      .filter((row) => row.scan_run_id === scanRunId)
      .sort((left, right) => left.position - right.position)
      .map(({ images, ...row }) => clone({ ...row, image_ids: (images ?? []).map((image) => image.id) }));
  }

  async takeReviewPacket(scanRunId, { maxGiven, givenUp }) {
    const waiting = () => this.reviewPackets
      .filter((row) => row.scan_run_id === scanRunId && row.verdict == null && row.not_captured == null)
      .sort((left, right) => (left.times_given ?? 0) - (right.times_given ?? 0) || left.position - right.position);
    for (const row of waiting()) {
      if ((row.times_given ?? 0) >= maxGiven) {
        Object.assign(row, { verdict: "unclear", reason: givenUp });
      }
    }
    const next = waiting()[0];
    if (!next) return null;
    next.times_given = (next.times_given ?? 0) + 1;
    return next.id;
  }

  async retryUnclearPackets(scanRunId) {
    for (const row of this.reviewPackets) {
      if (row.scan_run_id === scanRunId && row.verdict === "unclear" && !row.retried) {
        Object.assign(row, { verdict: null, reason: null, model: null, recorded_by: null, judged_at: null, times_given: 0, retried: true });
      }
    }
  }

  async judgeReviewPacket(id, { givenUp, verdict, reason, model, recordedBy, judgedAt }) {
    const row = this.reviewPackets.find((candidate) => candidate.id === id && candidate.not_captured == null
      && (candidate.verdict == null || (candidate.verdict === "unclear" && candidate.reason === givenUp)));
    if (!row) return null;
    Object.assign(row, { verdict, reason, model, recorded_by: recordedBy, judged_at: judgedAt });
    return row.scan_run_id;
  }

  async getPacketImage(imageId) {
    const image = this.reviewPackets.flatMap((row) => row.images ?? []).find((candidate) => candidate.id === imageId);
    return image ? Buffer.from(image.image, "base64") : null;
  }

  async getEvidenceImage(evidenceId) {
    const row = this.evidence.find((candidate) => candidate.id === evidenceId);
    return row?.image == null ? null : Buffer.from(row.image, "base64");
  }

  async createScanRun({
    scanTarget,
    mode,
    reason,
    scanOptions,
    complianceProfile,
    scannerContext,
    jobScope
  }) {
    const existingTarget = Array.from(this.scanTargets.values()).find(
      (record) =>
        record.siteKey === scanTarget.site_key &&
        record.environment === scanTarget.environment &&
        record.branch === scanTarget.branch
    );

    const target = existingTarget ?? {
      id: randomUUID(),
      siteKey: scanTarget.site_key,
      environment: scanTarget.environment,
      branch: scanTarget.branch,
      baseUrl: scanTarget.base_url
    };

    target.baseUrl = scanTarget.base_url;
    this.scanTargets.set(target.id, clone(target));

    const nowIso = new Date().toISOString();
    const run = {
      id: randomUUID(),
      scanTargetId: target.id,
      mode,
      state: "queued",
      reason,
      scanOptions: clone(scanOptions),
      scannerContext: clone(scannerContext),
      pagesScanned: 0,
      findingsTotal: 0,
      newCount: 0,
      resolvedCount: 0,
      persistentCount: 0,
      complianceProfile,
      startedAt: nowIso,
      completedAt: null,
      jobScope: clone(jobScope)
    };

    this.scanRuns.set(run.id, clone(run));

    return {
      run: mapRunRecord(run),
      scanTarget: mapScanTarget(target)
    };
  }

  async listScanTargets({ siteKey, environment, branch } = {}) {
    return Array.from(this.scanTargets.values())
      .filter((target) => (siteKey ? target.siteKey === siteKey : true))
      .filter((target) => (environment ? target.environment === environment : true))
      .filter((target) => (branch ? target.branch === branch : true))
      .map(mapScanTarget);
  }

  personReviewed(scanTargetId, subject) {
    return (this.manualReviews ?? []).some(
      (item) => item.scanTargetId === scanTargetId && item.subject === subject && (item.checkedBy ?? "person") === "person"
    );
  }

  async setManualReview(scanTargetId, review) {
    if (review.checkedBy === "agent" && this.personReviewed(scanTargetId, review.subject)) {
      return false;
    }
    await this.deleteManualReview(scanTargetId, review.subject);
    this.manualReviews.push({ scanTargetId, ...clone(review) });
    return true;
  }

  async deleteManualReview(scanTargetId, subject, { checkedBy = "person" } = {}) {
    if (checkedBy === "agent" && this.personReviewed(scanTargetId, subject)) {
      return false;
    }
    this.manualReviews = (this.manualReviews ?? []).filter(
      (item) => !(item.scanTargetId === scanTargetId && item.subject === subject)
    );
    return true;
  }

  async createReportedIssue(scanTargetId, issue) {
    this.reportedIssues = this.reportedIssues ?? [];
    const record = { id: randomUUID(), scanTargetId, ...clone(issue), status: "open", note: null, updatedBy: null, updatedAt: issue.createdAt };
    this.reportedIssues.push(record);
    return clone(record);
  }

  async updateReportedIssue(id, { status, note, updatedBy, updatedAt }) {
    const record = (this.reportedIssues ?? []).find((item) => item.id === id);
    if (!record) {
      return null;
    }
    Object.assign(record, { status, note, updatedBy, updatedAt });
    return clone(record);
  }

  async listReportedIssues(scanTargetId) {
    return (this.reportedIssues ?? []).filter((item) => item.scanTargetId === scanTargetId).map(clone);
  }

  async listManualReviews(scanTargetId) {
    return (this.manualReviews ?? []).filter((item) => item.scanTargetId === scanTargetId).map(clone);
  }

  async setRescanSchedule({ site_key: siteKey, environment, branch }, days) {
    const target = Array.from(this.scanTargets.values()).find(
      (record) => record.siteKey === siteKey && record.environment === environment && record.branch === branch
    );
    if (!target) {
      return null;
    }
    target.rescanEveryDays = days;
    return mapScanTarget(target);
  }

  async upsertScanTarget(scanTarget) {
    const existingTarget = Array.from(this.scanTargets.values()).find(
      (record) =>
        record.siteKey === scanTarget.site_key &&
        record.environment === scanTarget.environment &&
        record.branch === scanTarget.branch
    );

    const target = existingTarget ?? {
      id: randomUUID(),
      siteKey: scanTarget.site_key,
      environment: scanTarget.environment,
      branch: scanTarget.branch,
      baseUrl: scanTarget.base_url
    };

    target.baseUrl = scanTarget.base_url;
    this.scanTargets.set(target.id, clone(target));
    return mapScanTarget(target);
  }

  async listScanRuns({ siteKey, environment, branch } = {}) {
    return Array.from(this.scanRuns.values())
      .map((record) => {
        const scanTarget = this.scanTargets.get(record.scanTargetId);
        return {
          run: mapRunRecord(record),
          scanTarget: scanTarget ? mapScanTarget(scanTarget) : null
        };
      })
      .filter(({ scanTarget }) => scanTarget !== null)
      .filter(({ scanTarget }) => (siteKey ? scanTarget.siteKey === siteKey : true))
      .filter(({ scanTarget }) => (environment ? scanTarget.environment === environment : true))
      .filter(({ scanTarget }) => (branch ? scanTarget.branch === branch : true));
  }

  async getScanTarget({ siteKey, environment, branch }) {
    const record = Array.from(this.scanTargets.values()).find(
      (candidate) =>
        candidate.siteKey === siteKey &&
        candidate.environment === environment &&
        candidate.branch === branch
    );

    return record ? mapScanTarget(record) : null;
  }

  async getScanRun(scanRunId) {
    const record = this.scanRuns.get(scanRunId);
    if (!record) {
      return null;
    }

    const scanTarget = this.scanTargets.get(record.scanTargetId);
    if (!scanTarget) {
      return null;
    }

    return {
      run: mapRunRecord(record),
      scanTarget: mapScanTarget(scanTarget)
    };
  }

  async listRecordedNames() {
    return [
      ...[...this.statusEvents.values()].map((event) => event.changedBy),
      ...(this.manualReviews ?? []).map((review) => review.recordedBy),
      ...(this.deletedRuns ?? []).map((item) => item.deletedBy)
    ].filter(Boolean);
  }

  async listDeletedRuns(scanTargetId) {
    return (this.deletedRuns ?? []).filter((item) => item.scanTargetId === scanTargetId).map(clone);
  }

  async listRunPages(scanRunId) {
    return (this.runPages ?? []).filter((page) => page.scanRunId === scanRunId).map((page) => page.url).sort();
  }

  async listRunDocuments(scanRunId) {
    return (this.documents ?? []).filter((document) => document.scanRunId === scanRunId)
      .map((document) => ({ ...document, machineCheck: document.machineCheck ?? null }));
  }

  async listRunReviewItems(scanRunId) {
    return (this.reviewItems ?? []).filter((item) => item.scanRunId === scanRunId);
  }

  async cancelScanRun(scanRunId) {
    const run = this.scanRuns.get(scanRunId);
    run.cancelRequestedAt = new Date().toISOString();
    if (run.state === "queued") {
      Object.assign(run, { state: "cancelled", completedAt: run.cancelRequestedAt, stopReason: "Cancelled before it started." });
    }
  }

  async deleteScanRun(scanRunId, record = null) {
    const run = this.scanRuns.get(scanRunId);
    const existed = this.scanRuns.delete(scanRunId);
    if (!existed) {
      return false;
    }
    if (record) {
      this.deletedRuns = this.deletedRuns ?? [];
      this.deletedRuns.push({
        scanTargetId: run.scanTargetId, scanRunId, mode: run.mode, startedAt: run.startedAt ?? null,
        completedAt: run.completedAt ?? null, deletedBy: record.deletedBy, deletedAt: record.deletedAt
      });
    }

    for (const [instanceId, instance] of this.findingInstances.entries()) {
      if (instance.scanRunId === scanRunId) {
        this.findingInstances.delete(instanceId);
      }
    }

    for (const [findingId, finding] of this.findings.entries()) {
      const stillReferenced = Array.from(this.findingInstances.values()).some(
        (instance) => instance.findingId === findingId
      );
      if (!stillReferenced) {
        this.findings.delete(findingId);
      }
    }

    return true;
  }

  async getPreviousCompletedRun(scanRun) {
    const previous = Array.from(this.scanRuns.values())
      .filter(
        (candidate) =>
          candidate.scanTargetId === scanRun.scanTargetId &&
          candidate.id !== scanRun.id &&
          candidate.state === "completed" &&
          candidate.completedAt &&
          candidate.completedAt < scanRun.startedAt
      )
      .sort((left, right) => compareIsoDesc(left, right, "completedAt"))[0];

    if (!previous) {
      return null;
    }

    const scanTarget = this.scanTargets.get(previous.scanTargetId);
    return {
      run: mapRunRecord(previous),
      scanTarget: mapScanTarget(scanTarget)
    };
  }

  async listRunFindings(scanRunId) {
    const run = this.scanRuns.get(scanRunId);
    if (!run) {
      return [];
    }

    const scanTarget = this.scanTargets.get(run.scanTargetId);
    const instances = Array.from(this.findingInstances.values()).filter((record) => record.scanRunId === scanRunId);
    const findingIds = new Set(instances.map((record) => record.findingId));

    return Array.from(findingIds).map((findingId) => {
      const finding = this.findings.get(findingId);
      const ruleMetadata = this.ruleMetadata.get(finding.ruleId) ?? null;
      const latestInstance = instances
        .filter((record) => record.findingId === findingId)
        .sort((left, right) => compareIsoDesc(left, right, "detectedAt"))[0];

      return {
        finding: mapFindingRecord({ ...finding, ruleMetadata }),
        latestInstance: mapInstanceRecord(latestInstance),
        scanTarget: mapScanTarget(scanTarget)
      };
    });
  }

  async listRunResolvedFindings() {
    return [];
  }

  async listFindings({ siteKey, environment, branch } = {}) {
    return Array.from(this.findings.values())
      .map((record) => {
        const scanTarget = this.scanTargets.get(record.scanTargetId);
        const ruleMetadata = this.ruleMetadata.get(record.ruleId) ?? null;
        const latestInstance = Array.from(this.findingInstances.values())
          .filter((instance) => instance.findingId === record.id)
          .sort((left, right) => compareIsoDesc(left, right, "detectedAt"))[0];

        return {
          finding: mapFindingRecord({ ...record, ruleMetadata }),
          latestInstance: latestInstance ? mapInstanceRecord(latestInstance) : null,
          scanTarget: scanTarget ? mapScanTarget(scanTarget) : null
        };
      })
      .filter(({ latestInstance, scanTarget }) => latestInstance !== null && scanTarget !== null)
      .filter(({ scanTarget }) => (siteKey ? scanTarget.siteKey === siteKey : true))
      .filter(({ scanTarget }) => (environment ? scanTarget.environment === environment : true))
      .filter(({ scanTarget }) => (branch ? scanTarget.branch === branch : true));
  }

  async getFinding(findingId) {
    const finding = this.findings.get(findingId);
    if (!finding) {
      return null;
    }

    const scanTarget = this.scanTargets.get(finding.scanTargetId);
    const ruleMetadata = this.ruleMetadata.get(finding.ruleId) ?? null;
    const latestInstance = Array.from(this.findingInstances.values())
      .filter((instance) => instance.findingId === findingId)
      .sort((left, right) => compareIsoDesc(left, right, "detectedAt"))[0];

    return {
      finding: mapFindingRecord({ ...finding, ruleMetadata }),
      latestInstance: latestInstance ? mapInstanceRecord(latestInstance) : null,
      scanTarget: scanTarget ? mapScanTarget(scanTarget) : null
    };
  }

  async listFindingInstancesByFindingIds(findingIds) {
    const idSet = new Set(findingIds);
    return Array.from(this.findingInstances.values())
      .filter((instance) => idSet.has(instance.findingId))
      .map(mapInstanceRecord);
  }

  async applyFindingStatusUpdate({
    id,
    findingId,
    previousStatus,
    status,
    note,
    ignoreExpiresAt,
    changedBy,
    changedAt
  }) {
    const finding = this.findings.get(findingId);
    if (!finding) {
      return null;
    }

    const findingsSnapshot = new Map(this.findings);
    const statusEventsSnapshot = new Map(this.statusEvents);

    const updated = {
      ...finding,
      status,
      ignoreExpiresAt
    };

    try {
      this.findings.set(findingId, clone(updated));

      if (this.options.failStatusUpdateTransaction) {
        throw new Error("simulated status event failure");
      }

      this.statusEvents.set(id, {
        id,
        findingId,
        previousStatus,
        newStatus: status,
        note,
        ignoreExpiresAt,
        changedBy,
        changedAt
      });

      return this.getFinding(findingId);
    } catch (error) {
      this.findings = findingsSnapshot;
      this.statusEvents = statusEventsSnapshot;
      throw error;
    }
  }

  async expireIgnoredFindings(nowIso) {
    const expiredFindings = Array.from(this.findings.values()).filter(
      (finding) =>
        finding.status === "ignored" &&
        finding.ignoreExpiresAt &&
        finding.ignoreExpiresAt <= nowIso
    );

    for (const finding of expiredFindings) {
      finding.status = "open";
      finding.ignoreExpiresAt = null;
      this.findings.set(finding.id, clone(finding));
      this.statusEvents.set(randomUUID(), {
        id: randomUUID(),
        findingId: finding.id,
        previousStatus: "ignored",
        newStatus: "open",
        note: "Ignore expired automatically.",
        ignoreExpiresAt: null,
        changedBy: "system",
        changedAt: nowIso
      });
    }

    return expiredFindings.length;
  }

  async createStatusEvent(event) {
    this.statusEvents.set(event.id, clone(event));
  }

  async listStatusEvents(findingId) {
    // Newest first; among events at the same instant, the later one written.
    return Array.from(this.statusEvents.values())
      .filter((event) => event.findingId === findingId)
      .reverse()
      .sort((left, right) => (right.changedAt ?? "").localeCompare(left.changedAt ?? ""))
      .map(clone);
  }
}
