import type { StartBrowser } from "../contracts.ts";
import { Pool } from "./pool.ts";

export const startBrowser: StartBrowser = (egress, checkUrl) => Pool.start(egress, checkUrl);
