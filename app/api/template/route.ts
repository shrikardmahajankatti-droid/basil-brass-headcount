import { xlsxResponse } from "@/lib/download";
import { templateSpec } from "@/lib/fixtures";
import { handle } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/template — empty workbook with the Guests and Event headers. */
export const GET = handle(async () => xlsxResponse(templateSpec(), "basil-brass-template.xlsx"));
