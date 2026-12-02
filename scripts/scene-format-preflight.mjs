#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const QUERY = `-- Canvas v1 retirement preflight: counts only, no content, no owners.
select 'draft' as source, d.formatVersion as "formatVersion", a.kind as kind, count(*)::int as total
  from "documentDrafts" d
  join "artifacts" a on a.id = d."artifactId"
 where a.kind in ('canvas', 'deck')
 group by d."formatVersion", a.kind
union all
select 'revision' as source, r."formatVersion" as "formatVersion", a.kind as kind, count(*)::int as total
  from "artifactRevisions" r
  join "artifacts" a on a.id = r."artifactId"
 where a.kind in ('canvas', 'deck')
 group by r."formatVersion", a.kind
order by source, "formatVersion", kind;`;

const run = process.argv.includes("--run");

if (!run) {
  console.log("--- query (read-only, counts only) ---");
  console.log(QUERY);
  console.log("--- not executed: pass --run with DATABASE_URL set to run it ---");
  process.exit(0);
}

const url = process.env.DATABASE_URL ?? "";
if (url === "") {
  console.error("scene-format-preflight: DATABASE_URL is required to run the query");
  process.exit(1);
}

const result = spawnSync("psql", [url, "--no-psqlrc", "--quiet", "--csv", "--command", QUERY], {
  encoding: "utf8",
});
if (result.error) {
  console.error(`scene-format-preflight: psql is unavailable: ${result.error.message}`);
  process.exit(1);
}
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exit(result.status ?? 1);
