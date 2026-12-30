import type { CreateHandoff } from "../contracts.ts";
import { systemAlarm } from "./alarm.ts";
import { HandoffService } from "./handoff.ts";

/** Export: createHandoff. All sessions share one alarm. */
export const createHandoff: CreateHandoff = (browser, recipes) =>
  new HandoffService(browser, recipes, systemAlarm());
