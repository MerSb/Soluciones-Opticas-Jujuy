// usage: ./run.sh seed.ts all [on|off]   |   ./run.sh seed.ts promos on|off
import { boot, rawClient } from "./common.js";
boot();
const { seedCatalog, setPromos } = await import("./seed-lib.js");
const db = rawClient();
const [cmd, a] = process.argv.slice(2);
if (cmd === "all") {
  console.log("catalog", await seedCatalog(db));
  console.log("promos", await setPromos(db, (a as "on" | "off") ?? "on"));
} else if (cmd === "promos" && (a === "on" || a === "off")) {
  console.log("promos", await setPromos(db, a));
} else {
  console.error("usage: seed.ts all [on|off] | promos on|off");
  process.exit(2);
}
await db.$executeRawUnsafe("VACUUM (ANALYZE)");
await db.$disconnect();
