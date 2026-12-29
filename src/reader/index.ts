import type { Read } from "../contracts.ts";
import { Reader } from "./reader.ts";

/** Export: read. `checkUrl` is applied to the first URL and to every redirect. */
export const read: Read = (url, egress, checkUrl) => new Reader(egress, checkUrl).read(url);
