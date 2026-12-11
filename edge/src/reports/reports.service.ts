// AI reports on team behaviour, made from the live camera analysis on this PC (NestJS port of
// pcedge/ai_reports.py; same files, same Supabase Storage layout, same prompts).
//   1. Every 20 s it reads what each AI camera currently sees (people, posture, activity, talking, objects) from the
//      local camera servers. Only these text facts are kept, in pcedge/reports/samples-YYYY-MM-DD.jsonl. No pictures.
//   2. Every hour in office time (reports at 11:00 ... 18:00 cover 10:00-18:00), or when someone presses
//      "Generate now" on the website, it turns the last hour (or the day so far) into TEAM-LEVEL numbers per room and
//      asks an AI model (OpenRouter) for an organisational-behaviour report.
//   3. The report is stored in the private Supabase Storage bucket "ai-reports"; the website's AI reports page reads it.
// Privacy: only room/team totals and percentages go to the AI. No person numbers, no images, no names, no scores
// for individuals. Keys come from the project .env (OPENROUTER_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY).
import { Injectable, OnApplicationShutdown } from "@nestjs/common";
import * as path from "node:path";
import { fileLog } from "../common/log";
import { LOOPS, RUNNING_MSG, forever, hourlyLoop, resetLoops, stopLoops } from "./loops";
import { missingEnv, runNow } from "./report";
import { rt } from "./runtime";

@Injectable()
export class ReportsService implements OnApplicationShutdown {
  private running = false;

  /** Start everything `ai_reports.py` (no arguments) started: sampler, website requests, status, dashboard,
   *  timed sessions, lunch watcher, and the hourly reports. Logs to pcedge/reports/ai_reports.log.
   *  Returns false (and logs an ERROR) when a key is missing from the root .env, like the Python version refusing
   *  to start; the rest of the app keeps running. */
  start(): boolean {
    if (this.running) return true;
    rt.log = fileLog("ai-reports", path.join(rt.data, "ai_reports.log"));
    const miss = missingEnv();
    if (miss) {
      rt.log.error(miss);
      return false;
    }
    this.running = true;
    resetLoops();
    for (const [, name, body, every] of LOOPS) void forever(name, body, every);
    rt.log.info(RUNNING_MSG());
    void hourlyLoop();
    return true;
  }

  /** `ai_reports.py --now`: one manual report of the last hour, printed as JSON; throws if a .env key is missing. */
  static runNow = runNow;

  stop() {
    stopLoops();
    this.running = false;
  }

  onApplicationShutdown() {
    this.stop();
  }
}

export { runNow };
export * from "./py";
export { rt, SAMPLE_S, PERIOD, OFFICE, MODEL } from "./runtime";
export { CATS, category, kitchenTask, loadSamples, envStats, takeSample, tableSample, readSensors, cameras, sampleFile, envFile } from "./samples";
export {
  aggregate, tableStats, tableDetail, tableDetailMd, lunchMoments, pct, roomNames, mins, mmss, spans, overlap, cleanItem,
  officeMap, personTable, nextReportTime,
} from "./stats";
export { askAiRequest, parseReport, askAi, chat, answerQuestion, toGujarati, translateReport } from "./ai";
export { makeReport, dayStartKeepUs, missingEnv } from "./report";
export {
  sampleOnce, statusOnce, dashboardOnce, scheduleOnce, watchOnce, requestsOnce, aiSelect, aiCamsNow, at, grabAiFrame, LOOPS,
} from "./loops";
export * as prompts from "./prompts";
