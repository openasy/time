// The stub HR, CRM, Invoices and Expenses of e2e/run.sh, in a container of their own: the tests' fakes, which check
// every request against the products' openapi.json (server/siblings.json), with one person who reports to the owner,
// one company and one won deal.
import { company, employee, startFakes, wonDeal } from "../server/fakes.ts";

const fakes = await startFakes({ port: Number(process.env.STUBS_PORT ?? 4100), host: "0.0.0.0" });
const f = fakes.state;
f.employees = [
  employee({ id: "e1", name: "Olivia Owner", email: "owner@example.com", number: "1001" }),
  employee({ id: "e2", name: "Ece Engineer", email: "ece@example.com", number: "1002", manager: { id: "e1", name: "Olivia Owner" } }),
];
f.companies = [company("c1", "Yıldız Mimarlık")];
f.deals = [wonDeal("deal-1", "Yıldız office move", { id: "c1", name: "Yıldız Mimarlık" }, 90000)];
console.log(`stub products on ${fakes.base}`);
