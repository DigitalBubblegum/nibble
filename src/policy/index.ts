import type { CreateActionLog, LoadPolicy } from "../contracts.ts";
import { RulesLoader } from "./load.ts";
import { ActionLogFile } from "./log.ts";

export const loadPolicy: LoadPolicy = (securityFile) => new RulesLoader().load(securityFile);

export const createActionLog: CreateActionLog = (logFile) => new ActionLogFile(logFile);
