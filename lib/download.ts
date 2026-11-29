import { buildXlsx, type WorkbookSpec } from "@/lib/fixtures";

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export async function xlsxResponse(spec: WorkbookSpec, filename: string): Promise<Response> {
  const bytes = await buildXlsx(spec);
  return new Response(new Blob([bytes.slice().buffer as ArrayBuffer], { type: XLSX_TYPE }), {
    status: 200,
    headers: {
      "content-type": XLSX_TYPE,
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
}
