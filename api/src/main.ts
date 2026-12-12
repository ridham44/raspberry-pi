import { Logger } from "@nestjs/common";
import { createApp } from "./app.factory";
import { env } from "./common/config";

async function bootstrap() {
  const app = await createApp();
  await app.listen(env.port, process.env.HOST || "0.0.0.0");
  Logger.log(`listening on port ${env.port}`, "NetraIQ API");
}
bootstrap();
