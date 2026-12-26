import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

describe("Task 7 — SyncStatusPill & ShareResolutionDrawer UI state contracts", () => {
  it("renders SyncStatusPill accessible role=status across all sync modes", async () => {
    const { SyncStatusPill } = await import("@/components/SyncStatusPill");

    const localHtml = renderToStaticMarkup(
      React.createElement(SyncStatusPill, { mode: "device_local", pendingCount: 0, needsReconnect: false })
    );
    expect(localHtml).toContain('role="status"');
    expect(localHtml).toContain("Local Profile");

    const offlineHtml = renderToStaticMarkup(
      React.createElement(SyncStatusPill, { mode: "neon_central", pendingCount: 4, needsReconnect: false })
    );
    expect(offlineHtml).toContain("4 queued");

    const reconnectHtml = renderToStaticMarkup(
      React.createElement(SyncStatusPill, {
        mode: "neon_central",
        pendingCount: 0,
        needsReconnect: true,
        onReconnect: () => {},
      })
    );
    expect(reconnectHtml).toContain("Reconnect Google");
  });

  it("renders ShareResolutionDrawer 3-step progress, side-by-side disambiguation cards, and reason badge", async () => {
    const { ShareResolutionDrawer } = await import("@/components/ShareResolutionDrawer");

    const html = renderToStaticMarkup(
      React.createElement(ShareResolutionDrawer, {
        stage: "confirm",
        sourceHost: "instagram.com",
        candidates: [
          {
            id: 1005,
            title: "Don",
            year: "2006",
            lang: "Hindi",
            confidence: 0.72,
            reason: "Same title — pick release year",
          },
          {
            id: 1006,
            title: "Don",
            year: "2022",
            lang: "Tamil",
            confidence: 0.69,
            reason: "Matched from your clue only",
          },
        ],
        onSelectCandidate: () => {},
        onSavePending: () => {},
        onClose: () => {},
      })
    );
    expect(html).toContain("2006");
    expect(html).toContain("2022");
    expect(html).toContain("Matched from your clue only");
    expect(html).toContain("Save to Pending Inbox");
  });
});
