import { xlsxResponse } from "@/lib/download";
import { sampleSpec } from "@/lib/fixtures";
import { handle } from "@/lib/http";
import { liveSampleSpec } from "@/lib/live-sample";
import { isLiveMode } from "@/lib/mail/live";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/sample — the EV-01 demo workbook (9 guests); in live mode, the EV-LIVE1 plus-address test workbook. */
export const GET = handle(async () =>
  isLiveMode() ? xlsxResponse(liveSampleSpec(), "live-test.xlsx") : xlsxResponse(sampleSpec(), "sample.xlsx"),
);
