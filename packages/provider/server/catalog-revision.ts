import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { profileDirectory } from "./runtime/profile.js";

const readJson = (file: string): Promise<Record<string, unknown> | undefined> =>
  readFile(file, "utf8").then(
    (text) => JSON.parse(text) as Record<string, unknown>,
    () => undefined,
  );

/**
 * The provider catalog facts that decide which models the bundled routes list (ADR 20, ADR 27,
 * ADR 39, ADR 41, ADR 54), from the Bundle's cache in the Harness Home. A new catalog with the same
 * models, or a plan read again unchanged, leaves it as it was.
 */
async function catalogFacts(home: string): Promise<string> {
  const cache = join(home, "cache", "paseo-harness");
  const [plan, catalog, explabs, sakura, vibe, nexus] = await Promise.all([
    readJson(join(cache, "commandcode-plan.json")),
    readJson(join(cache, "commandcode-catalog.json")),
    readJson(join(cache, "explabs-catalog.json")),
    readJson(join(cache, "sakura-ai-engine-catalog.json")),
    readJson(join(cache, "mistral-vibe-catalog.json")),
    readJson(join(cache, "fireworks-nexus-catalog.json")),
  ]);
  const models = Array.isArray(catalog?.models)
    ? (catalog.models as Array<Record<string, unknown>>).map((model) => [model.id, model.name, model.hidden, model.zdr, model.minimumPlan, model.category])
    : [];
  return createHash("sha256")
    // Experiential Labs' models follow the key's catalog (ADR 27).
    .update(
      JSON.stringify([
        plan?.planId ?? null,
        models,
        explabs?.key ?? null,
        Array.isArray(explabs?.models) ? (explabs.models as Array<{ id?: unknown }>).map((model) => model.id) : [],
        // Sakura AI Engine's models follow the key's list (ADR 39).
        sakura?.key ?? null,
        Array.isArray(sakura?.ids) ? sakura.ids : [],
        // Mistral Vibe's models follow the key's Vibe Code catalog (ADR 41).
        vibe?.key ?? null,
        Array.isArray(vibe?.models)
          ? (vibe.models as Array<Record<string, unknown>>).map((model) => [model.id, model.name, model.contextWindow, model.input, model.efforts])
          : [],
        // Fireworks Nexus's models and plan follow the key's catalog (ADR 54).
        nexus?.key ?? null,
        nexus?.plan ?? null,
        Array.isArray(nexus?.models) ? (nexus.models as Array<Record<string, unknown>>).map((model) => [model.id, model.name]) : [],
      ]),
    )
    .digest("hex")
    .slice(0, 16);
}

/**
 * Changes whenever anything that shapes the catalog changes: the Bundle, Global's dsh plugins, the
 * settings and keys in the Harness Home, and Command Code's plan and catalog. Paseo discovers the catalog again when it
 * does.
 */
export async function catalogRevision(home: string, bundleVersion: string): Promise<string> {
  const files = [join(profileDirectory(home), "cordis.patch.yml"), join(profileDirectory(home), "package.json"), join(home, "cordis.patch.yml"), join(home, ".credentials.yaml"), join(home, ".env")];
  const [stamps, catalog] = await Promise.all([Promise.all(files.map((file) => stat(file).then((s) => s.mtimeMs, () => 0))), catalogFacts(home)]);
  return `${bundleVersion}:${stamps.join(",")}:${catalog}`;
}
