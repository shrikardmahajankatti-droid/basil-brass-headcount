"use client";

/**
 * Drag-and-drop + click-to-browse upload. Dropped and picked files call the same `onFile` (the page's existing upload
 * function). The native input#file (data-testid="upload") stays in the DOM, enabled, for Playwright's setInputFiles.
 */
import { CheckCircle2, FileSpreadsheet, Loader2, UploadCloud } from "lucide-react";
import { type RefObject, useState } from "react";
import StarBorder from "@/app/_reactbits/StarBorder";

export interface UploadedFile {
  name: string;
  size: number;
}

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const isXlsx = (f: File) => /\.xlsx$/i.test(f.name.trim());

export function formatSize(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function Dropzone(props: {
  fileRef: RefObject<HTMLInputElement | null>;
  busy: boolean;
  current: UploadedFile | null;
  loaded: boolean;
  onFile: (file: File) => void;
}) {
  const [over, setOver] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "note"; text: string } | null>(null);

  function take(files: FileList | null | undefined, fromDrop: boolean) {
    const list = Array.from(files ?? []);
    if (list.length === 0) return;
    const first = list[0];
    // Dropped files are checked here (no API call); picked files keep today's path, where the server validates.
    if (fromDrop && !isXlsx(first)) {
      setMessage({ tone: "error", text: ".xlsx files only" });
      return;
    }
    setMessage(list.length > 1 ? { tone: "note", text: `${list.length} files dropped: only the first (${first.name}) was used.` } : null);
    props.onFile(first);
  }

  const openPicker = () => {
    if (!props.busy) props.fileRef.current?.click();
  };

  return (
    <div className="relative">
      {over && (
        <StarBorder
          as="div"
          aria-hidden
          className="pointer-events-none absolute inset-0 z-10"
          radius={16}
          thickness={2}
          color="#c99a3a"
          backgroundColor="transparent"
          borderColor="transparent"
          hover="none"
          clickPulse={false}
          theme="light"
          duration={3}
        />
      )}
      <div
        data-testid="dropzone"
        data-drag-over={over || undefined}
        role="button"
        tabIndex={0}
        onClick={openPicker}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openPicker();
          }
        }}
        onDragEnter={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          if (!over) setOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          take(e.dataTransfer.files, true);
        }}
        className={`flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-4 py-6 text-center transition-colors ${
          over ? "border-brass-400 bg-brass-50" : "border-slate-300 bg-slate-50 hover:border-basil-400 hover:bg-basil-50"
        }`}
      >
        {props.busy ? (
          <Loader2 aria-hidden className="h-8 w-8 animate-spin text-basil-600" />
        ) : (
          <UploadCloud aria-hidden className={`h-8 w-8 ${over ? "text-brass-600" : "text-basil-600"}`} />
        )}
        <p className="text-sm font-semibold text-slate-900">{over ? "Drop to upload" : "Drag & drop your .xlsx here"}</p>
        <p className="text-xs text-slate-600">or click to browse</p>
      </div>
      {/* The native input stays in the DOM, enabled, for setInputFiles; the dropzone is its keyboard/mouse control. */}
      <label className="sr-only" htmlFor="file">
        Excel guest list (.xlsx)
      </label>
      <input
        ref={props.fileRef}
        id="file"
        name="file"
        type="file"
        tabIndex={-1}
        accept={`.xlsx,${XLSX_TYPE}`}
        data-testid="upload"
        className="sr-only"
        onChange={(e) => take(e.target.files, false)}
      />
      <p className="mt-2 text-center text-xs text-slate-600">
        Need the format?{" "}
        <a href="/api/template" className="font-medium text-basil-700 underline underline-offset-2 hover:text-basil-800">
          Download template
        </a>
      </p>

      <div aria-live="polite" className="mt-2 space-y-1 text-sm">
        {props.current && (
          <p data-testid="upload-file" className="flex items-center gap-2 text-slate-700">
            <FileSpreadsheet aria-hidden className="h-4 w-4 shrink-0 text-basil-600" />
            <span className="truncate font-medium">{props.current.name}</span>
            <span className="shrink-0 text-xs text-slate-500">{formatSize(props.current.size)}</span>
            {props.busy && <span className="shrink-0 text-xs text-slate-500">Uploading…</span>}
            {!props.busy && props.loaded && (
              <span data-testid="upload-success" className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs font-medium text-basil-700">
                <CheckCircle2 aria-hidden className="h-3.5 w-3.5" /> Event loaded
              </span>
            )}
          </p>
        )}
        {message && (
          <p
            data-testid={message.tone === "error" ? "drop-error" : "drop-note"}
            role={message.tone === "error" ? "alert" : undefined}
            className={message.tone === "error" ? "font-medium text-rose-700" : "text-slate-600"}
          >
            {message.text}
          </p>
        )}
        {props.current && !props.busy && (
          <button type="button" data-testid="replace-file" onClick={openPicker} className="text-xs font-medium text-basil-700 underline underline-offset-2">
            Replace file
          </button>
        )}
      </div>
    </div>
  );
}
