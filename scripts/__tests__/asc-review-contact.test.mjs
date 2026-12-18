import { describe, expect, it } from "vitest";
import { copyContact } from "../asc-review-contact.mjs";

const contact = {
  contactFirstName: "Test", contactLastName: "Reviewer", contactEmail: "review@example.com", contactPhone: "+1 415 555 0101",
};
const version = { id: "draft", attributes: { platform: "IOS", appVersionState: "PREPARE_FOR_SUBMISSION" } };

function fixture({ beta = contact, existing = null, versions = [version], fail = false, saved = contact } = {}) {
  const writes = [];
  const read = async (url, options) => {
    expect(url.origin).toBe("https://api.appstoreconnect.apple.com");
    expect(options.redirect).toBe("error");
    const path = url.pathname;
    if (options.method !== "GET") {
      writes.push([options.method, path, JSON.parse(options.body).data]);
      return Response.json({ data: {} });
    }
    if (path === "/v1/apps") {
      const bundleId = url.searchParams.get("filter[bundleId]");
      expect(bundleId).toBe("me.ethanasm.tinytransit");
      return Response.json({ data: [{ id: "tiny", attributes: { bundleId } }] });
    }
    if (path === "/v1/apps/tiny/betaAppReviewDetail") {
      if (fail) return new Response("private error details", { status: 403 });
      return Response.json({ data: { attributes: { ...beta, notes: "private", demoAccountPassword: "excluded" } } });
    }
    if (path === "/v1/apps/tiny/appStoreVersions") return Response.json({ data: versions });
    expect(path).toBe("/v1/appStoreVersions/draft/appStoreReviewDetail");
    const attributes = writes.length ? saved : existing;
    return attributes ? Response.json({ data: { id: "review", attributes } }) : new Response(null, { status: 404 });
  };
  return { run: () => copyContact("mock", read), writes };
}

describe("App Review contact", () => {
  it("copies only the four contact fields to the iOS draft, then verifies them", async () => {
    const { run, writes } = fixture();
    expect(await run()).toMatch(/saved and verified/);
    expect(writes).toEqual([["POST", "/v1/appStoreReviewDetails", {
      type: "appStoreReviewDetails", attributes: contact,
      relationships: { appStoreVersion: { data: { id: "draft", type: "appStoreVersions" } } },
    }]]);
  });

  it("fills a missing field without sending other attributes", async () => {
    const { run, writes } = fixture({ existing: { ...contact, contactPhone: null } });
    await run();
    expect(writes).toEqual([["PATCH", "/v1/appStoreReviewDetails/review", {
      type: "appStoreReviewDetails", id: "review", attributes: { contactPhone: contact.contactPhone },
    }]]);
  });

  it("does nothing if the contact already matches", async () => {
    const { run, writes } = fixture({ existing: contact });
    expect(await run()).toMatch(/already matches/);
    expect(writes).toEqual([]);
  });

  it.each([
    { beta: { ...contact, contactEmail: " " } },
    { beta: { ...contact, contactPhone: "4155550101" } },
    { existing: { contactLastName: "Different" } },
    { versions: [] },
    { versions: [version, version] },
    { versions: [{ ...version, attributes: { ...version.attributes, appVersionState: "IN_REVIEW" } }] },
    { versions: [{ ...version, attributes: { ...version.attributes, platform: "MAC_OS" } }] },
  ])("refuses an incomplete, conflicting or ambiguous contact transfer %#", async options => {
    const { run, writes } = fixture(options);
    await expect(run()).rejects.toThrow();
    expect(writes).toEqual([]);
  });

  it("requires successful readback and does not print Apple error bodies", async () => {
    await expect(fixture({ saved: {} }).run()).rejects.toThrow(/Could not verify/);
    await expect(fixture({ fail: true }).run()).rejects.toThrow(/^App Store Connect returned HTTP 403 for GET\.$/);
  });
});
