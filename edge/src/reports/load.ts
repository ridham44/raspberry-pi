// Starts the AI reports part. Kept separate so the gateway can be built and tested on its own.
export async function loadReports(): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require("./reports.service");
  const svc = new mod.ReportsService();
  await svc.start();
}
