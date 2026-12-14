import { Controller, Get, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthController } from "./auth/auth.controller";
import { AuthGuard, Public } from "./auth/auth.guard";
import { CommandsController } from "./commands/commands.controller";
import { SupabaseService } from "./common/supabase.service";
import { MailService } from "./common/mail.service";
import { CompanyService } from "./company/company.service";
import { CamerasController } from "./live/cameras.controller";
import { LiveController } from "./live/live.controller";
import { ReportsController } from "./reports/reports.controller";
import { AlertsController } from "./alerts/alerts.controller";
import { AdminController } from "./admin/admin.controller";
import { PcController } from "./pc/pc.controller";

@Controller()
class HealthController {
  // GET /api/health -> for Docker / the reverse proxy (no login needed, no data)
  @Public()
  @Get("health")
  health() {
    return { ok: true };
  }
}

@Module({
  controllers: [HealthController, AuthController, LiveController, CamerasController, CommandsController, ReportsController, AlertsController, AdminController, PcController],
  providers: [SupabaseService, MailService, CompanyService, { provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
