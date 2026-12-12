import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { env } from "./common/config";

async function bootstrap() {
  const missing = Object.entries({ SUPABASE_URL: env.supabaseUrl, SUPABASE_ANON_KEY: env.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: env.serviceKey, AUTH_SECRET: env.authSecret }).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) Logger.warn(`missing settings: ${missing.join(", ")} (see .env.example)`, "NetraIQ API");
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ["error", "warn", "log"] });
  app.useBodyParser("json", { limit: "10mb" });                 // staff face photos (max 5 x 1.5 MB)
  app.setGlobalPrefix("api");
  app.getHttpAdapter().getInstance().disable("x-powered-by");
  await app.listen(env.port, process.env.HOST || "0.0.0.0");
  Logger.log(`listening on port ${env.port}`, "NetraIQ API");
}
bootstrap();
