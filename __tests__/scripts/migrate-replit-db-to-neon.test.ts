/**
 * @jest-environment node
 */
import { spawnSync } from "node:child_process";
import path from "node:path";

describe("migrate-replit-db-to-neon dry-run", () => {
  it("prints the cutover plan without opening database connections", () => {
    const result = spawnSync(
      process.execPath,
      [path.join(process.cwd(), "scripts/migrate-replit-db-to-neon.mjs")],
      {
        encoding: "utf8",
        env: { ...process.env, CI: "true" },
      }
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("DRY-RUN");
    expect(result.stdout).toContain("MCP_ENCRYPTION_KEY");
    expect(result.stdout).toContain("SHOPSTR_READ_ONLY");
  });
});
