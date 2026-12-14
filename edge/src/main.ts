// NetraIQ office PC (NestJS): one process instead of the four Python services.
//   gateway  NVR snapshots, AI camera processes, website commands + heartbeat, web server (port from nvr.yaml)
//   tunnel   cloudflared quick tunnel to the gateway, renewed when it dies
//   wifi     stays on the office Wi-Fi that reaches the NVR
//   reports  samples the AI cameras every 20 s, hourly / lunch / Conference AI reports, questions, schedule
// Setup page: http://localhost:<port>/setup (this PC only). PCEDGE_DIR / NVR_CFG point the app at a copy of pcedge/ for tests.
// EDGE_PARTS=gateway,tunnel,wifi,reports (default: all; notifications + staff sync run with the gateway). EDGE_PORT overrides the port. EDGE_READONLY=1 = test mode
// (no commands, heartbeat, AI processes, tunnel, Wi-Fi changes or reports), safe next to the live system.
import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { GatewayController } from "./gateway/gateway.controller";
import { GatewayService, READONLY } from "./gateway/gateway.service";
import { TunnelService } from "./tunnel/tunnel.service";
import { WifiService } from "./wifi/wifi.service";
import { loadReports } from "./reports/load";
import { AlertsService } from "./alerts/alerts.service";
import { SetupController } from "./setup/setup.controller";
import { SetupService } from "./setup/setup.service";

const PARTS = new Set((process.env.EDGE_PARTS || "gateway,tunnel,wifi,reports").split(",").map((s) => s.trim()));

@Module({ controllers: [SetupController, GatewayController], providers: [GatewayService, TunnelService, WifiService, AlertsService, SetupService] })
class EdgeModule {}

async function bootstrap() {
  const app = await NestFactory.create(EdgeModule, { logger: ["error", "warn"] });
  app.enableShutdownHooks();
  app.getHttpAdapter().getInstance().disable("x-powered-by");
  const gw = app.get(GatewayService);
  const port = Number(process.env.EDGE_PORT || gw.cfg.port || 8003);
  const host = gw.cfg.host || "127.0.0.1";                 // PC: 127.0.0.1 (only the tunnel connects)
  if (PARTS.has("gateway")) gw.start();
  await app.listen(port, host);
  if (READONLY) {
    if (process.env.EDGE_TEST_TUNNEL === "1" && process.env.EDGE_TUNNEL_URL_FILE) app.get(TunnelService).start(port);   // own files only
    console.log(`edge TEST MODE on ${host}:${port}: gateway read-only, no tunnel / Wi-Fi / reports`);
    return;
  }
  if (PARTS.has("tunnel")) app.get(TunnelService).start(port);
  if (PARTS.has("wifi")) app.get(WifiService).start();
  if (PARTS.has("gateway")) app.get(AlertsService).start();         // notifications up, enrolled staff down
  if (PARTS.has("reports")) await loadReports();
  console.log(`edge running on ${host}:${port}: ${[...PARTS].join(", ")}`);
}
void bootstrap();
