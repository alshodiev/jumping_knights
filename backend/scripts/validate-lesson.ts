// Checks a lesson.json against the same rules the server uses.  npx tsx scripts/validate-lesson.ts lesson.json
import fs from "node:fs";
import { lessonSpecSchema } from "../src/lessonSpec.js";
const r = lessonSpecSchema.safeParse(JSON.parse(fs.readFileSync(process.argv[2], "utf8")));
console.log(r.success ? `OK: ${r.data.puzzles.length} puzzles` : `INVALID: ${r.error.issues.map((i) => i.message).join("; ")}`);
process.exit(r.success ? 0 : 1);
