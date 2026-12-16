// Optional: cameras dropped into the app's config folder as import-cameras.json are added at startup.
// The file is deleted afterwards, because stream addresses contain camera credentials.
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export function importCameras(manager, dir, log) {
  const file = join(dir, "import-cameras.json");
  if (!existsSync(file)) return;
  let list;
  try {
    list = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(list)) throw new Error("expected a list of cameras");
  } catch (e) {
    log("warning", `import-cameras.json ignored: ${e.message}`);
    return;
  }
  let added = 0;
  for (const cam of list) {
    try {
      manager.add(cam);
      added++;
    } catch (e) {
      log("warning", `import: skipped "${cam?.name}": ${e.message}`);
    }
  }
  log("info", `import: ${added} of ${list.length} camera(s) added from import-cameras.json`);
  try {
    unlinkSync(file);
  } catch (e) {
    log("warning", `import: could not delete import-cameras.json: ${e.message}`);
  }
}
