import { xlsxResponse } from "@/lib/download";
import { sampleSpec } from "@/lib/fixtures";
import { handle } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/sample — the EV-01 demo workbook (9 guests). */
export const GET = handle(async () => xlsxResponse(sampleSpec(), "sample.xlsx"));
