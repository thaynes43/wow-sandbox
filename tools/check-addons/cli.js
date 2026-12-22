import { checkAll } from "./check.js";

const { folders, problems } = checkAll(process.argv[2] ?? "addons");
for (const problem of problems) console.error(problem);
console.log(`${folders.length} addon(s) checked, ${problems.length} problem(s).`);
process.exitCode = problems.length > 0 ? 1 : 0;
