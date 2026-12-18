// Contact data stays in memory. Never print Apple response bodies or exceptions.
import { pathToFileURL } from "node:url";
import { token } from "./asc-certificates.mjs";

const bundle = "me.ethanasm.tinytransit";
const fields = ["contactFirstName", "contactLastName", "contactEmail", "contactPhone"];
const type = "appStoreReviewDetails";
const draft = "PREPARE_FOR_SUBMISSION";

class ReviewError extends Error {}

function one(page, message) {
  if (page?.data?.length !== 1 || !page.data[0].id || page.links?.next) throw new ReviewError(message);
  return page.data[0];
}

function getContact(detail) {
  return Object.fromEntries(fields.map(key => [key, detail?.attributes?.[key]?.trim() ?? ""]));
}

export async function copyContact(auth, fetchImpl = fetch) {
  async function request(path, { query = {}, method = "GET", data, optional = false } = {}) {
    const url = new URL("https://api.appstoreconnect.apple.com/v1/" + path);
    url.search = new URLSearchParams(query).toString();
    const response = await fetchImpl(url, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: { Authorization: "Bearer " + auth, ...(data && { "Content-Type": "application/json" }) },
      body: data && JSON.stringify({ data }),
    });
    if (optional && response.status === 404) return { data: null };
    if (!response.ok) throw new ReviewError("App Store Connect returned HTTP " + response.status + " for " + method + ".");
    return response.json();
  }

  const app = one(await request("apps", {
    query: { "filter[bundleId]": bundle, "fields[apps]": "bundleId" },
  }), "Expected one Tiny Transit app.");
  if (app.attributes.bundleId !== bundle) throw new ReviewError("Unexpected app.");
  const base = "apps/" + encodeURIComponent(app.id);
  const source = await request(base + "/betaAppReviewDetail", {
    query: { "fields[betaAppReviewDetails]": fields.join(",") }, optional: true,
  });
  const contact = getContact(source.data);
  if (!contact.contactFirstName || !contact.contactLastName ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.contactEmail) ||
      !/^\+[1-9]\d{5,14}$/.test(contact.contactPhone.replace(/[\s().-]/g, ""))) {
    throw new ReviewError("TestFlight needs a complete review contact with an international phone number. Nothing changed.");
  }
  const version = one(await request(base + "/appStoreVersions", {
    query: { "filter[platform]": "IOS", "filter[appVersionState]": draft, "fields[appStoreVersions]": "platform,appVersionState" },
  }), "Expected one editable iOS draft. Nothing changed.");
  if (version.attributes.platform !== "IOS" || version.attributes.appVersionState !== draft) {
    throw new ReviewError("Unexpected platform or version state.");
  }
  const read = async () => (await request("appStoreVersions/" + encodeURIComponent(version.id) + "/appStoreReviewDetail", {
    query: { "fields[appStoreReviewDetails]": fields.join(",") }, optional: true,
  })).data;
  const existing = await read();
  const current = getContact(existing);
  if (fields.some(k => current[k] && current[k] !== contact[k])) {
    throw new ReviewError("The App Review contact differs from TestFlight. Nothing changed.");
  }

  // Never copy review notes, login details or attachments. Fill blanks only.
  const missing = fields.filter(key => !current[key]);
  if (!missing.length) return "App Review contact already matches TestFlight.";
  if (existing?.id) {
    const attributes = Object.fromEntries(missing.map(k => [k, contact[k]]));
    await request(type + "/" + encodeURIComponent(existing.id), {
      method: "PATCH", data: { type, id: existing.id, attributes },
    });
  } else if (existing === null) {
    const appStoreVersion = { data: { type: "appStoreVersions", id: version.id } };
    await request(type, { method: "POST", data: { type, attributes: contact, relationships: { appStoreVersion } } });
  } else {
    throw new ReviewError("Could not identify the App Review record. Nothing changed.");
  }
  const saved = getContact(await read());
  if (!fields.every(k => saved[k] === contact[k])) throw new ReviewError("Could not verify the saved App Review contact.");
  return "App Review contact saved and verified.";
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { ASC_API_KEY_P8: p8, ASC_API_KEY_ID: keyId, ASC_API_KEY_ISSUER_ID: issuerId } = process.env;
    if (!p8 || !keyId || !issuerId) throw new ReviewError("App Store Connect credentials are missing.");
    console.log(await copyContact(token({ p8, keyId, issuerId })));
  } catch (err) {
    console.error(err instanceof ReviewError ? err.message : "App Review contact check failed.");
    process.exitCode = 1;
  }
}
